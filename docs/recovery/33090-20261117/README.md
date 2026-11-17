# 33090 前端建置來源恢復

本次從現役前端建置器 image `sha256:84f1ec772fb65e1255d6e7dcf89d32b59f061b0f795754975d6eac3c296fb658` 恢復的檔案列於 frontend-builder-files.json，紀錄原路徑與 SHA-256。該 image 建出的 334 個頂層前端資產與現役 33090 同名同 SHA-256；其 client/src 與 packages/data-provider/src 對應 Git a601b67d 的 3,092 個追蹤檔案在換行正規化後一致。

這是可稽核的來源恢復候選，尚須由此 Git 提交完整重建並比較所有產物、執行測試與啟動驗證，不能僅憑上述證據視為正式基底或部署。
