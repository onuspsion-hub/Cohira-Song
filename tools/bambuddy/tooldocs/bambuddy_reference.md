# Bambuddy Reference — REST API

Bambuddy exposes a REST API for programmatic control. This document is the
reference for the endpoints the model can use.

**Base URL:** `http://127.0.0.1:{port}/api/v1` (the tool's assigned port, default 8000).

**Auth:** send an API key in the `X-API-Key` header. Create keys in
Settings > API Keys. The built-in API browser (also under Settings > API Keys)
lists every endpoint with live execution.

**Rate limits:** Read 100/min, Write 30/min, Control 10/min.

---

## Printers

### List printers
```
GET /printers
```
Returns an array of printers: `id`, `name`, `ip_address`, `serial_number`, `model`, `status`.

### Get printer
```
GET /printers/{id}
```
Includes `current_print` (filename, progress, remaining_time) when printing.

### Get printer status (live)
```
GET /printers/{id}/status
```
Returns live telemetry:
```json
{
  "id": 1, "name": "X1C-Lab", "connected": true,
  "state": "RUNNING", "progress": 45, "remaining_time": 3600,
  "layer_num": 120, "total_layers": 267,
  "temperatures": { "nozzle": 220, "nozzle_target": 220, "bed": 60, "bed_target": 60, "chamber": 35 },
  "hms_errors": [ { "code": "0x8004", "full_code": "03008004", "description": "Filament ran out." } ],
  "awaiting_plate_clear": false
}
```
`state` is the firmware value: `IDLE`, `PREPARE`, `SLICING`, `RUNNING`, `PAUSE`, `FINISH`, `FAILED`.

### Refresh printer status
```
POST /printers/{id}/refresh-status
```
Requests a full status update (useful after swapping spools).

### Clear HMS errors
```
POST /printers/{id}/hms/clear
```
Permission: `printers:control`.

### Clear plate
```
POST /printers/{id}/clear-plate
```
Acknowledges the plate is cleared so the queue can dispatch the next job.
Permission: `printers:clear_plate`.

### Set print speed
```
POST /printers/{id}/print-speed?mode=N
```
`mode`: 1 (Silent 50%), 2 (Standard 100%), 3 (Sport 124%), 4 (Ludicrous 166%).
Permission: `printers:control`.

### Add / update / delete printer
```
POST   /printers          { name, ip_address, access_code, serial_number }
PATCH  /printers/{id}     { name, ... }
DELETE /printers/{id}
```

---

## Print Queue

### Get queue
```
GET /queue?printer_id=1&status=pending
```

### Add to queue
```
POST /queue
{ "archive_id": 123, "printer_id": 1, "scheduled_time": "2024-01-15T18:00:00Z" }
```

### Remove from queue
```
DELETE /queue/{id}
```

### Reorder queue
```
POST /queue/reorder
{ "order": [3, 1, 2, 4] }
```

---

## Archives

### List archives
```
GET /archives?search=benchy&status=success&limit=50&offset=0
```
Returns `{ total, archives: [...] }` with name, filename, printer, duration, status, filament_used.

### Get archive
```
GET /archives/{id}
```

### Update archive
```
PATCH /archives/{id}
{ "name": "...", "notes": "...", "tags": ["gift"], "filament_used_grams": 46.16 }
```

### Delete archive
```
DELETE /archives/{id}
```

### Download 3MF
```
GET /archives/{id}/3mf
```

### Export archives
```
GET /archives/export?format=csv
```

---

## Spool Inventory

### List spools
```
GET /inventory/spools?include_archived=false
```

### Get spool
```
GET /inventory/spools/{id}
```

### Find spool by tag
```
GET /inventory/spools/by-tag?tray_uuid=...&tag_uid=...
```

---

## Statistics

### Get statistics
```
GET /statistics?printer_id=1&start_date=...&end_date=...
```
Returns total_prints, successful_prints, failed_prints, success_rate, total_print_time, total_filament_used, total_cost.

---

## Camera

### Snapshot (JPEG)
```
GET /printers/{id}/camera/snapshot
```

### Stream (MJPEG)
```
GET /printers/{id}/camera/stream?fps=10
```

### Stop stream
```
POST /printers/{id}/camera/stop
```

---

## System

### Health check
```
GET /health
```
Returns `{ status, database, mqtt }`.

### System info
```
GET /system/info
```
Returns version, uptime, database stats.

---

## Error format

```json
{ "detail": "Error message", "code": "ERROR_CODE" }
```

| Code | Meaning |
|------|---------|
| 400 | Bad request |
| 401 | Unauthorized (no/invalid API key) |
| 403 | Forbidden (insufficient permissions) |
| 404 | Not found |
| 429 | Rate limited |
| 500 | Server error |
