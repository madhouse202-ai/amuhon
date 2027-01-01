# UI改善 第7弾（99283dc起点）
A 権利一覧RPCはstaging 17,352件、JSONB 1,943,431 bytes。pg_stat_statements 144回平均4262ms 最大7683ms、前回discover 14.43秒。過去の500は汎用ログだけで原因断定不可。台帳だけ20秒、公式一覧と並列、失敗段階の記録、ブラウザーは同一進行中通信だけ共有し30秒制限・一時障害時1回再試行。失敗時も照合必須。react-server条件でworks-catalog-route（台帳503含む）、catalog-request合格。次はB、ブラウザーはCと統合。D最新版資料待ち。
