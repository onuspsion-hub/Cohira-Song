# AD Ladder — Worked Examples

## Example 1: simple start/stop (CLICK)
Motor runs while START (X1) is on and STOP (X2, NC) is not tripped.
```json
ladder.new_program("motor", "CLICK")
ladder.add_rung("motor",
  comment="start/stop motor",
  logic=[ {"kind":"NO","tag":"X1"}, {"kind":"NC","tag":"X2"} ],
  outputs=[ {"kind":"OUT","tag":"Y1"} ])
ladder.render("motor")
```

## Example 2: seal-in (latch) circuit
```json
ladder.add_rung("motor",
  comment="seal-in: output latches after momentary start",
  logic=[ {"or":[
    [ {"kind":"NO","tag":"X1"} ],
    [ {"kind":"NO","tag":"Y1"} ]
  ]},
  {"kind":"NC","tag":"X2"} ],
  outputs=[ {"kind":"OUT","tag":"Y1"} ])
```

## Example 3: timer
```json
ladder.add_rung("motor",
  comment="run for 5s after start",
  logic=[ {"kind":"NO","tag":"X1"} ],
  outputs=[ {"kind":"TMR","tag":"T1","preset":5000,"timebase":"ms"} ])
```

## Example 4: compare + counter
```json
ladder.add_rung("motor",
  comment="increment count when V2000 equals 100",
  logic=[ {"kind":"NO","tag":"X1"} ],
  outputs=[ {"kind":"COMP","a":"V2000","op":"EQ","b":100},
            {"kind":"CNT","tag":"C1","preset":5} ])
```
