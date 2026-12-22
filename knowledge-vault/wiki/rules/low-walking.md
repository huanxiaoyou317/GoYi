---
{
  "kind": "rule",
  "id": "low-walking",
  "type": "point",
  "enabled": true,
  "description": "少步行时排除带有相应规划标记的点位",
  "conditions": {
    "preference": "lowWalking"
  },
  "params": {
    "attribute": "planning.avoidLowWalking"
  }
}
---

# 少步行时排除带有相应规划标记的点位
