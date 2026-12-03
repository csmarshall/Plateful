# Contributing

Base your pull request on the `develop` branch. For how the project is laid out and how to run it locally, see [Architecture](README.md#architecture) and [Development](README.md#development) in the README.

Careful: a running dev backend connects to the printers in its database and can control them. You do not need a running backend or a printer for the checks below.

## Backend tests

You need Python 3.12 or newer (the Docker image uses 3.12). You can use any 3.12+ interpreter in place of `python3.12` below. The backend and frontend command blocks each start from the repository root.

```bash
cd backend
python3.12 -m venv .venv
.venv/bin/pip install -r requirements-dev.txt
.venv/bin/pytest -q -rs
```

Some tests are skipped when something is missing, and `-rs` lists them with the reason:

- Tests that need the Orca profiles look for Snapmaker Orca at `/Applications/Snapmaker Orca.app` (macOS only).
- The video conversion test needs `ffmpeg` on your `PATH`.

## Lint

Ruff checks all Python in the repository for real errors only (syntax errors and Pyflakes), not for style. The settings are in [`ruff.toml`](ruff.toml). After installing the backend requirements above, run this from the repository root:

```bash
backend/.venv/bin/ruff check .
```

## Frontend tests and build

Use Node 26. With Node 22 to 25, `npm test` fails with `MODULE_NOT_FOUND`.

```bash
cd frontend
npm ci
npm test
npm run build
```
