#!/usr/bin/env bash
# Локальный сквозной тест: wrangler dev + локальная D1 + имитация ElevenLabs/Twilio.
set -euo pipefail
export WRANGLER_SEND_METRICS=false WRANGLER_HIDE_BANNER=true
cd "$(dirname "$0")/.."
TOKEN="test-token-0123456789abcdef0123456789abcdef"
cat > .dev.vars <<VARS
MCP_AUTH_TOKEN=$TOKEN
ELEVENLABS_API_KEY=test-el-key
TWILIO_ACCOUNT_SID=ACtest
TWILIO_AUTH_TOKEN=test
ELEVENLABS_AGENT_ID=agent_test
ELEVENLABS_PHONE_NUMBER_ID=phnum_test
ELEVENLABS_BASE_URL=http://127.0.0.1:8788
TWILIO_BASE_URL=http://127.0.0.1:8788
TEST_NUMBERS=+37369123456
CALL_HOURS=
VARS
rm -rf .wrangler/state
npx wrangler d1 migrations apply caller_db --local >/dev/null
node test/mock-apis.mjs 2>/tmp/mock.log & MOCK=$!
setsid npx wrangler dev --port 8787 --test-scheduled >/tmp/wrangler.log 2>&1 & WR=$!
trap 'kill $MOCK 2>/dev/null; kill -- -$WR 2>/dev/null; rm -f .dev.vars' EXIT
for i in $(seq 1 60); do curl -sf localhost:8787/health >/dev/null && break; sleep 1; done

U="http://localhost:8787/mcp/$TOKEN"
rpc() { curl -s "$U" -H 'content-type: application/json' -d "$1"; }
tool() { rpc "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"tools/call\",\"params\":{\"name\":\"$1\",\"arguments\":$2}}"; }
pass=0; fail=0
check() { if echo "$2" | grep -q -- "$3"; then echo "PASS $1"; pass=$((pass+1)); else echo "FAIL $1: $2" | head -c 800; echo; fail=$((fail+1)); fi; }

check "no auth -> 401" "$(curl -s -o /dev/null -w '%{http_code}' -X POST localhost:8787/mcp -d '{}')" "401"
check "bearer auth" "$(curl -s localhost:8787/mcp -H "authorization: Bearer $TOKEN" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"ping"}')" '"result"'
check "initialize" "$(rpc '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"t","version":"1"}}}')" '"protocolVersion":"2025-06-18"'
check "notification -> 202" "$(curl -s -o /dev/null -w '%{http_code}' "$U" -H 'content-type: application/json' -d '{"jsonrpc":"2.0","method":"notifications/initialized"}')" "202"
check "tools/list" "$(rpc '{"jsonrpc":"2.0","id":2,"method":"tools/list"}')" '"place_call"'
check "bad E.164" "$(tool prepare_call '{"phone":"069123456","callee_name":"X","callee_type":"restaurant","goal":"Узнать часы работы в субботу","language":"ru"}')" 'E.164'
check "country whitelist" "$(tool prepare_call '{"phone":"+14155550123","callee_name":"X","callee_type":"restaurant","goal":"Узнать часы работы в субботу","language":"en"}')" 'не в белом списке'
check "private person refused" "$(tool prepare_call '{"phone":"+37322123456","callee_name":"Иван","callee_type":"private_person","goal":"Узнать часы работы в субботу","language":"ru"}')" 'частным лицам'
check "card data refused" "$(tool prepare_call '{"phone":"+37322123456","callee_name":"X","callee_type":"restaurant","goal":"Оплатить бронь картой","context":"карта 4111 1111 1111 1111","language":"ru"}')" 'номер карты'
check "test number not in list" "$(tool prepare_call '{"phone":"+37369999999","callee_name":"Я","callee_type":"test_own_number","goal":"Тестовый звонок себе","language":"ru"}')" 'TEST_NUMBERS'

P=$(tool prepare_call '{"phone":"+373 22 123 456","callee_name":"Ресторан Тест","callee_type":"restaurant","goal":"Забронировать столик на субботу 19:30 на 4 человек","language":"ru","questions":["Есть ли терраса?"],"context":"Бронь на имя Константин"}')
check "prepare ok (fixed line)" "$P" '"line_type":"FIXED"'
check "prepare cost" "$P" '"telephony_rate_per_min":0.4946'
PID=$(echo "$P" | grep -o 'prep_[a-f0-9]\{20\}' | head -1)

C=$(tool place_call "{\"prepared_call_id\":\"$PID\"}")
check "place ok" "$C" '"status":"in_progress"'
CID=$(echo "$C" | grep -o 'call_[a-f0-9]\{20\}' | head -1)
check "plan reuse blocked" "$(tool place_call "{\"prepared_call_id\":\"$PID\"}")" 'уже использован'

P2=$(tool prepare_call '{"phone":"+37369123456","callee_name":"Мой номер","callee_type":"test_own_number","goal":"Тестовый звонок себе для проверки","language":"ro"}')
check "prepare mobile" "$P2" '"line_type":"MOBILE"'
PID2=$(echo "$P2" | grep -o 'prep_[a-f0-9]\{20\}' | head -1)
check "concurrency limit" "$(tool place_call "{\"prepared_call_id\":\"$PID2\"}")" 'Уже идёт другой звонок'

R=$(tool get_call_result "{\"call_id\":\"$CID\"}")
check "result in progress" "$R" '"status":"in_progress"'
sleep 2
R=$(tool get_call_result "{\"call_id\":\"$CID\"}")
check "result done" "$R" '"status":"done"'
check "result outcome" "$R" 'Столик на сб 19:30'
check "result twilio price" "$R" '"telephony_source":"twilio"'
check "result transcript" "$R" 'Да, слушаю'

C2=$(tool place_call "{\"prepared_call_id\":\"$PID2\"}")
check "second call ok" "$C2" '"status":"in_progress"'
CID2=$(echo "$C2" | grep -o 'call_[a-f0-9]\{20\}' | head -1)
check "cancel active" "$(tool cancel_call "{\"call_id\":\"$CID2\"}")" '"status":"cancelled"'
check "twilio end called" "$(cat /tmp/mock.log)" 'Status=completed'
check "language override sent" "$(cat /tmp/mock.log)" '"language":"ro"'

P3=$(tool prepare_call '{"phone":"+37322123457","callee_name":"Клиника","callee_type":"clinic","goal":"Узнать, есть ли запись к стоматологу","language":"ru"}')
PID3=$(echo "$P3" | grep -o 'prep_[a-f0-9]\{20\}' | head -1)
check "cancel prepared" "$(tool cancel_call "{\"call_id\":\"$PID3\"}")" 'звонка не было'

P4=$(tool prepare_call '{"phone":"+37369123456","callee_name":"Мой номер","callee_type":"test_own_number","goal":"Ещё один тестовый звонок","language":"en"}')
check "daily counters" "$P4" '"today":{"calls":2'
check "call log" "$(tool get_call_log '{"days":1}')" 'Ресторан Тест'
check "cron watchdog" "$(curl -s 'localhost:8787/__scheduled?cron=*+*+*+*+*')" 'Ran scheduled'
sleep 2; curl -s 'localhost:8787/__scheduled?cron=*+*+*+*+*' >/dev/null; sleep 1
check "cancelled call reconciled" "$(tool get_call_log '{"days":1}')" '"cost_is_estimate":0,"outcome":"Столик на сб 19:30 на 4","summary":"Столик забронирован.","needs_owner_decision":0,"error":null},{"id":"call_'
echo "---- $pass passed, $fail failed"
[ "$fail" = 0 ]
