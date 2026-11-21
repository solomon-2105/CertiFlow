# Setup (Windows PowerShell or any shell)
Needs Node 20+, Docker Desktop, Git.

1. git clone <repo-url>
2. cd certiflow
3. copy server\.env.example server\.env   (macOS/Linux: cp server/.env.example server/.env)
4. docker compose up --build
5. API: http://localhost:4000/health  Verify page: http://localhost:4000/
6. Demo data (seeded automatically): users u_anika, u_dev, u_meera, u_kabir, u_neha, u_farah.
7. End-to-end demo (second terminal): node samples/e2e-smoke.js

## Run the tests
Stop the full stack first (the Docker worker would consume test events).
1. docker compose up -d postgres redis
2. cd server
3. npm install
4. npx prisma generate
5. npm test
Expected: 45 tests pass. Tests wipe batch data in the Compose database.