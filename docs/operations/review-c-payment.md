# 修正工程C 決済・返金・異常時処理

起点 43c7c7a。隔離PostgreSQL 17と合成注文、署名付きモックのみを使用。実環境未反映。

- P1-04 先着した返金通知を保存しても入金後の保留が false になることを再現。通知と入金を同じPaymentIntentのトランザクションロックで直列化し、DBのアカウント・モードと一致する先着記録を入金反映時に検出して同時に保留。
- P1-05 アカウント取得失敗後も印刷データ取得可能だった。外部照会前に注文行ロック下で一時照合票を登録。通信失敗時は維持し、対象集合と照合票が一致した成功時だけ消す。正式保留は解除しない。
- P2-03 保留照会失敗で paid、review=false、resumeState=unknown でも注文完了表示になった。本人用領収情報と再開照合の双方で確認できた場合のみ完了を表示。照会不能なら入金確認済み・手配状況確認中。
- P1-06 受付停止中の異議申立て記録0件を再現。新規注文、Checkout発行、既存Webhook、既存照合を分離。受付を止めるときは AMUHON_ORDER_INTAKE_ENABLED と AMUHON_CHECKOUT_ISSUANCE_ENABLED をともに 0 にする。既存通知は AMUHON_PAYMENT_WEBHOOK_ENABLED、既存照合は AMUHON_PAYMENT_RECONCILIATION_ENABLED で制御。4変数とも未指定または 1 の場合のみ従来の環境・認証条件に進む。本番の新規注文・Checkoutは引き続き本番有効化とサーバー生成の両方が必要。既存決済の処理には受付フラグを要求せず、環境・鍵・アカウントとDBの照合を維持する。手動再照合の停止中も署名済み通知に必要な照合は続く。

## 検証・引き継ぎ

- tests/run-preprint-isolated.mjs の --refund-events と --refund-events-live が合格。入稿・発送拒否、正常復帰、既存返金の重複・順序逆転・余剰入金、保留照会失敗、受付停止中の署名・モード拒否と入金・異議申立て記録、返金通知の取得失敗時の保存・再試行応答を確認。
- order-draft-route、order-checkout-route、stripe-webhook-route、order-payment-reconciliation-route の計85件、TypeScript、変更対象のESLint合格。
- 追加migration 20261227000300 は実DB未適用。別途承認後にDBとWebの切替を合わせ、非公開環境でWebhook再送、同時照合、購入者表示を確認する。実Stripe・実DB操作なし。本番注文無効、削除保留を維持。
- 工程C終了。残りP1が1件、P2が5件、P3が3件。次回は工程Dの対象番号とレビュー原文を確認する。
