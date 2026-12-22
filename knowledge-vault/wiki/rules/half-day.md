---
{
  "kind": "rule",
  "id": "half-day",
  "type": "route",
  "enabled": true,
  "description": "新建半天行程只用一个时段",
  "conditions": {
    "span": 0.5
  },
  "params": {
    "maxPeriods": 1
  }
}
---

# 新建半天行程只用一个时段
