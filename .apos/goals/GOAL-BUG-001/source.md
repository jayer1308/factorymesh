# Lỗi

Re-running the inventory migration chain on a lived-in database fails once a faulty_lot_quarantine stock movement exists

- Cho trước: inventory DB migrated fresh, then a faulty_lot_quarantine movement row exists (any real recall, post-GOAL-011)
- Khi: the full migration chain re-runs on service restart/redeploy
- Thì: migration succeeds and unknown movement kinds are still refused on new writes
- Gợi ý tái hiện (nơi lỗi hiện ra): services/inventory/drizzle/0006_m5.sql
