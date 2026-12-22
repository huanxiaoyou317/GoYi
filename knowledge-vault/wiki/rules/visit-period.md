---
{
  "kind": "rule",
  "id": "visit-period",
  "type": "point",
  "enabled": true,
  "description": "不安排在点位规划策略排除的时段",
  "conditions": {
    "scope": "visit"
  },
  "params": {
    "attribute": "planning.excludedPeriods"
  }
}
---

# 不安排在点位规划策略排除的时段
