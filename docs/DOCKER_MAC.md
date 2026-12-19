# Run Chess Room on your Mac

Docker Desktop runs a small Linux environment on your Mac. Compose reads
`compose.yaml` and starts PostgreSQL, applies database migrations, starts
the FastAPI server and serves the React site. You already have the Docker
command installed if `docker --version` prints a number. Docker Desktop
must also be running before any `docker compose` command works.

## 1. Start Docker Desktop

1. Press **Command + Space** to open Spotlight.
2. Type **Docker** and open the Docker application. Give it a minute.
   Keep it open. Wait for **Engine running** or the green running indicator.
3. Press **Command + Space** again. Type **Terminal** and press Return.
4. Copy one command at a time from this guide. Paste with **Command + V**
   and press **Return**. Wait for the prompt ending in `%` or `$` before
   entering another command, except where the guide asks for a new tab.

```bash
docker info --format '{{.ServerVersion}}'
```

A version number means the engine answered. Continue to step 2.

**If you see “Cannot connect to the Docker daemon”**

1. Run `docker desktop status` (Docker Desktop 4.37 or later; otherwise use the app). If stopped, run `docker desktop start`.
   Wait until Docker Desktop reports that the engine is running.
2. Run `docker context show`. For the local Docker Desktop setup on your Mac,
   expect `desktop-linux`. If it says something else, run `docker context ls`.
   If `desktop-linux` is listed, select it with `docker context use desktop-linux`.
3. Try the version check above again. If it still fails, save work in other
   containers first. Restarting Docker interrupts them. Open Docker Desktop,
   choose **Troubleshoot → Restart Docker Desktop**, wait for the engine,
   and retry. The Terminal equivalent is `docker desktop restart`.
4. If it still fails, open [Docker's troubleshooting guide](https://docs.docker.com/desktop/troubleshoot-and-support/troubleshoot/).
   Save the exact error from the version check. Avoid **Clean / Purge data**,
   **Reset to factory defaults**, and `docker compose down -v`. They can
   remove local databases. Never paste passwords or your `.env` file in a chat.

## 2. Open the right folder

1. Open Terminal and clone the repository, then move into it:

   ```bash
   git clone https://github.com/kevinplaza-dev/chess-app.git
   cd chess-app
   ```

   The `chess-app` folder holds **compose.yaml**, **backend**, **frontend**,
   **docs** and **scripts** together. That is the project root. If you already
   have a clone, run `git pull` inside it instead.
2. Check the folder and tools.

```bash
ls compose.yaml backend/Dockerfile frontend/Dockerfile
docker compose version
python3 --version
```

If the first command says **No such file or directory**, `cd` into the folder
containing `compose.yaml`. If Python is missing, install
[Python 3.12 for macOS](https://www.python.org/downloads/macos/), reopen
Terminal and `cd` back into the project folder.

## 3. Choose how to handle your database

**First time, or a separate test copy** — run the next two commands in the
new folder. The project name keeps test data separate from the original
project. Use the same name whenever you reopen this test copy.

```bash
export COMPOSE_PROJECT_NAME=chess-preview
python3 scripts/configure_env.py
```

Expect **Local configuration is ready: .env**. A fresh database starts
empty. If an old copy is running, stop its services before step 4 to free
the ports. Use Docker Desktop's **Containers** tab to stop just that project.

**Upgrading an existing local database** — back up the existing database
before upgrading. In a separate Terminal tab, `cd` into the old project
folder and run `docker compose ls -a`. Note the old project name in the
NAME column. If you used `-p`, use that original name. With the old database
running, use the correct project name in place of `chess-app` below.

```bash
export COMPOSE_PROJECT_NAME=chess-app
mkdir -p -m 700 "$HOME/ChessBackups"
(umask 077 && docker compose exec -T db sh -c 'pg_dump -U "$POSTGRES_USER" -d "$POSTGRES_DB" -Fc' > "$HOME/ChessBackups/chess-$(date +%Y%m%d-%H%M%S).dump")
echo $?
```

A zero means the backup command succeeded. In Finder press **Command + Shift + G**,
type `~/ChessBackups`, press Return and check the new file has a nonzero size. If the backup failed, resolve it before continuing.
Stop the old project with `docker compose stop`. In Finder press
**Command + Shift + .** to show hidden files. Copy the old `.env` to the
new project root. Keep the original. In the **new folder's Terminal tab**
run the same `export COMPOSE_PROJECT_NAME=chess-app` with your original
project name. Preserve the old credentials.

## 4. Build and start

```bash
docker compose --profile test config -q
docker compose up --build -d
docker compose ps -a
```

The first command normally prints nothing. The first build can take several
minutes. Download and build progress is normal. After startup, look for
`db` and `api` running and healthy, `frontend` running, and `migrate` showing
**Exited (0)**. It finishes after applying the schema. If health says
**starting**, wait 30 seconds and repeat `docker compose ps -a`.

```bash
docker compose exec api alembic current
curl -fsS http://localhost:8000/health/ready
```

Expect a migration marked **(head)** and a successful readiness response.
Open [Chess Room](http://localhost:5173) in your browser. Register a test
account for a new database, or sign in to the existing one.

**If startup fails**, run `docker compose logs --tail=60 migrate api db frontend`.
Check for an already occupied port (5432, 8000 or 5173) or a failed migration.
Stop any other local copy using that port. If an existing account seems
missing, verify the original project name and credentials before changing
anything. Do not remove volumes.

**If port 5432 or 8000 is already allocated**, containers from an older copy
still hold the ports. They usually belong to the project named `chess-app`.
Stop them without deleting data, then start again. Run one command at a time:

```bash
docker compose ls -a
docker compose -p chess-app stop
docker compose up --build -d
```

If `docker compose ls -a` shows the old copy under another name, use that
name in place of `chess-app`. `stop` keeps the old database volume.

## 5. Verify the Docker build

Run these in the same project tab to complete the deferred container checks.
The test services use their own disposable database. Wait for each command
to finish. If a command fails, save its name and the last few error lines,
with secrets removed.

```bash
docker compose --profile test run --build --rm test
docker compose --profile test run --build --rm frontend_test
docker compose exec api ruff check --no-cache app alembic tests engine_tests scripts
docker compose exec api mypy --cache-dir=/tmp/chess-mypy
docker compose exec api alembic check
python3 -m unittest discover -s scripts -p 'test_*.py' -v
```

Look for passed tests, a successful frontend build, clean Ruff and mypy
reports, no new upgrade operations and the final helper result **OK**.
After Phase 12 the backend run ends with `772 passed, 9 skipped` and the
frontend run with `Tests  204 passed (204)` (these are the Linux numbers; a
Mac should match).
The phase notes list additional browser checks. A working site alone
does not verify these test containers.

**Migration round trip (Phase 12, migration 0007).** The test run above
already includes `test_migration_0007.py`. To run only that check on the
disposable test database, expect a `passed` line and no failures:

```bash
docker compose --profile test run --build --rm test sh -c "alembic upgrade head && pytest -q tests/integration/test_migration_0007.py"
```

To round-trip your development database too, do it before uploading any
avatar: the downgrade deletes uploaded pictures (accounts, games and ratings
stay). Back up first as in step 3. Expect `0006` after the first `current`,
`0007 (head)` after the second, and no new upgrade operations.

```bash
docker compose exec api alembic downgrade 0006
docker compose exec api alembic current
docker compose exec api alembic upgrade head
docker compose exec api alembic current
docker compose exec api alembic check
```

## 6. Run the browser tests and the network smokes

These run against a separate, disposable **e2e stack**: its own database kept
in memory, its own API on port 8100 and its own site on port 5180. Your
development database is never touched, and Chess Room from step 4 can keep
running. Every e2e start begins with an empty database. The browser tests
pass at least twice in a row on one start; after several runs the
leaderboard pages fill with earlier test players, so stop the stack (step 8)
and start it again (step 2) for a clean slate. Run each command on its own
line in the same project tab, and wait for each to finish.

1. Install the frontend tools and the test browser. This needs Node.js 22.12
   or later (`node --version`). The last command returns to the project root.

```bash
cd frontend
npm ci
npx playwright install chromium
cd ..
```

2. Build and start the e2e stack. It returns when every service is ready.
   Expect `db_e2e`, `api_e2e` and `frontend_e2e` **Healthy** and
   `migrate_e2e` **Exited**. Keep the service name at the end: without it,
   Compose would also start the development services.

```bash
docker compose --profile e2e up -d --build --wait frontend_e2e
```

3. Run the browser tests. They cover the practice board, a timed game, history
   import and replay, history contrast, computer play, social play (watch
   links, chat, draws, rematch, presence), profiles and avatars, and
   leaderboard and profile contrast in every theme. They take about three
   minutes. Expect **8 passed**. The last command returns to the project root.

```bash
cd frontend
npm run e2e
cd ..
```

   If a test fails, open the report with `npx playwright show-report` from
   the `frontend` folder. Screenshots and traces of the failure are in
   `frontend/test-results`.

4. Check the history contrast in the other themes (see `docs/THEMES.md`). Each
   command ends with **1 passed**. The leaderboard and profile contrast in
   step 3 already covers every theme.

```bash
cd frontend
APPEARANCE='{"theme":"gilded","pieces":"classic","effects":false}' npx playwright test history-contrast
APPEARANCE='{"theme":"nitro","pieces":"classic","effects":false}' npx playwright test history-contrast
cd ..
```

5. Run the network smokes inside the e2e API container. Each ends with a line
   containing **passed**, except the computer smoke, which prints **Live
   move** and **Hard reply** timings.

```bash
docker compose --profile e2e exec -e SMOKE_ORIGIN=http://localhost:5180 api_e2e python scripts/wire_smoke.py
docker compose --profile e2e exec -e SMOKE_ORIGIN=http://localhost:5180 api_e2e python scripts/history_smoke.py
docker compose --profile e2e exec -e SMOKE_ORIGIN=http://localhost:5180 api_e2e python scripts/computer_smoke.py
docker compose --profile e2e exec -e SMOKE_ORIGIN=http://localhost:5180 api_e2e python scripts/matchmaking_smoke.py
```

6. Run the delivery smoke against one worker. Expect **Opponent delivery:
   n=30** with a maximum under 100 ms. This latency check runs only here, on
   your Mac: CI's shared machines are too noisy for it.

```bash
docker compose --profile e2e exec -e SMOKE_ORIGIN=http://localhost:5180 api_e2e python scripts/delivery_smoke.py
```

7. Run the delivery smoke again across two workers. The first command starts a
   second worker on port 8001 inside the same container. Wait five seconds
   before the second command. The third command restarts the e2e API, which
   stops the extra worker.

```bash
docker compose --profile e2e exec -d api_e2e uvicorn app.main:create_app --factory --host 127.0.0.1 --port 8001
docker compose --profile e2e exec -e SMOKE_ORIGIN=http://localhost:5180 -e SMOKE_PEER_URL=http://127.0.0.1:8001 api_e2e python scripts/delivery_smoke.py
docker compose --profile e2e restart api_e2e
```

If a delivery run fails on a busy Mac, close other apps and run it once more.
Save the printed numbers either way. Do not change the 100 ms limit.

8. Stop and remove the e2e stack. Its in-memory database goes with it; your
   development database is not affected. Do not use `docker compose down -v`
   here: it would also delete the development database volume.

```bash
docker compose --profile e2e rm --stop --force db_e2e migrate_e2e api_e2e frontend_e2e
```

## 7. Finish for the day

Run `docker compose stop` to stop Chess Room and keep the database.
Next time open Docker Desktop, go back to the same project folder,
repeat your `export COMPOSE_PROJECT_NAME=...` command in every new Terminal
tab, and run `docker compose up -d`. Rebuild with `--build` after code changes.
