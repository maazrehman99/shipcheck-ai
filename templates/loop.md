## How to test a change with shipcheck

shipcheck gives you a real browser plus the app's backend logs, network calls and socket messages on one timeline. You do the thinking; shipcheck does the clicking and collects the proof. Every command prints a short answer.

1. **See what changed:** `{{BIN}} changed`, then read the diff (`git diff`) so you know what the feature should do.
2. **Plan 3–6 user steps** for the change: the happy path, empty or wrong input, one edge case, and the phone screen if there is UI. Test only what the change touches.
3. **Start:** `{{BIN}} new "<feature name>"`, then `{{BIN}} up` (starts or attaches to the app, opens the browser).
4. **For each step:**
   - `{{BIN}} step "<what the user does>"`
   - act: `open /path`, `look` (page outline with refs like e12), `click e12`, `fill e7 "text"`, `press Enter`, `hold Space 1500`, `viewport phone`
   - prove it: `expect text "Saved"`, `expect url /done`, `expect visible e9`
   - prove the data: `{{BIN}} db "select status from orders order by id desc limit 1"` or `expect db "select count(*) from invites where email = 'sam@example.com'" 1` (read-only; only if the config has a database)
   - `{{BIN}} check` — lists problems for this step: console errors, failed requests with their reply, backend error lines with stack traces, socket errors
5. **Finish:** `{{BIN}} shot "<name>"` where a picture helps, then `{{BIN}} report "<one-line summary>"`.
6. **If there are problems:** find the cause in the code (the check output names the request, the reply and the backend stack line), fix it, and run the failing step again. Do not say the work is done while `check` shows a problem you caused. If a problem is expected (a 400 you test on purpose, a request that is meant to be blocked), mark it: `{{BIN}} allow "<text or /regex/>" "<why>"` — it then shows as expected, not as a failure.
7. **Keep it:** when the flow passes, `{{BIN}} save-test "<name>"` writes a normal Playwright test that replays without AI.
8. `{{BIN}} down` when finished (it also stops by itself after 30 idle minutes).

Rules: shipcheck only opens localhost unless the config allows another host. Never test production. Use test accounts, never real user data. If the app needs a login, sign in once; the browser remembers it.
Passwords: never ask the user to paste a password into the chat. Run `{{BIN}} secret list`; if the one you need is missing, ask the user to run `{{BIN}} secret set TEST_PASSWORD` themselves, then type it with `fill e5 "{{secret:TEST_PASSWORD}}"`. Values are hidden everywhere.
Avoid flows with real side effects (sending email or SMS, payments, paid API calls in a loop) unless the user asked for them.
If `up` says a port is used by a server from another folder, stop and tell the user: do not test a different copy of the app.
If nothing app-related changed, or the change cannot be tested in a browser, say so and run `{{BIN}} skip "<reason>"`.

Other commands: `logs [source] [--errors]`, `js "<expression>"`, `wait text "<t>"`, `wait gone "<t>"`, `select e5 "value"`, `tick e5`, `upload e5 file.png`, `back`, `reload`, `status`, `check --all`.
