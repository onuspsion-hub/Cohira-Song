# Bambuddy Examples — Worked Examples

Progressive examples showing how to monitor and control a Bambu Lab printer
through Bambuddy's REST API.

---

## Example 1: Check health

```
GET /api/v1/health
```

**Result:**
```json
{ "status": "healthy", "database": "connected", "mqtt": "connected" }
```

---

## Example 2: List printers

```
GET /api/v1/printers
```

**Result:**
```json
[
  { "id": 1, "name": "Workshop X1C", "ip_address": "192.168.1.100", "model": "X1 Carbon", "status": "idle" }
]
```

---

## Example 3: Check live printer status

```
GET /api/v1/printers/1/status
```

**Result:**
```json
{
  "state": "RUNNING", "progress": 45, "remaining_time": 3600,
  "layer_num": 120, "total_layers": 267,
  "temperatures": { "nozzle": 220, "bed": 60, "chamber": 35 },
  "hms_errors": []
}
```

---

## Example 4: See what's printing and how long is left

1. `GET /api/v1/printers/1/status` → read `state`, `progress`, `remaining_time`.
2. If `state` is `FINISH` or `FAILED`, check `awaiting_plate_clear`.

---

## Example 5: Queue a print

1. `GET /api/v1/archives?search=benchy` → find the archive id.
2. `POST /api/v1/queue` with `{ "archive_id": 123, "printer_id": 1 }`.

---

## Example 6: Clear a finished print's plate

```
POST /api/v1/printers/1/clear-plate
```

This releases the queue gate so the next job can dispatch.

---

## Example 7: Grab a camera snapshot

```
GET /api/v1/printers/1/camera/snapshot
```

Returns a JPEG image.

---

## Example 8: Full monitoring workflow

1. `GET /api/v1/health` → confirm Bambuddy is up.
2. `GET /api/v1/printers` → list printers.
3. `GET /api/v1/printers/{id}/status` → live state, progress, temps, errors.
4. Report to the human: what's printing, progress %, time remaining, any HMS errors.
