---
{
  "kind": "rule",
  "id": "visit-category",
  "type": "point",
  "enabled": true,
  "description": "交通资料不能作为游览地点",
  "conditions": {
    "scope": "visit"
  },
  "params": {
    "excludedCategories": [
      "traffic"
    ]
  }
}
---

# 交通资料不能作为游览地点
