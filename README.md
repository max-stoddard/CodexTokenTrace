# Codex Token Spend Dashboard

Local dashboard to analyze Codex token usage from local `~/.codex` artifacts.

## Quick start

1. Install dependencies:

```bash
npm install
```

2. Start backend + frontend:

```bash
npm run dev
```

3. Open the printed local URL (typically `http://localhost:5173`).

## Notes

- The backend reads Codex logs from `~/.codex` by default.
- Exact token remaining requires setting 5-hour and 7-day caps in the dashboard config panel.
