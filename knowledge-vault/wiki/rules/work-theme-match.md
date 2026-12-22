---
{
  "kind": "rule",
  "id": "work-theme-match",
  "appliesWhen": "strict-work-theme",
  "relationType": "filmed_at",
  "requiredStatus": "verified",
  "requires": [
    "matchingWorkId",
    "matchingPlaceId",
    "verifiedOn",
    "directEvidence"
  ]
}
---

# 严格作品主题

每个主题站都须通过作品和地点双端匹配，并具备已核准的直接依据。
