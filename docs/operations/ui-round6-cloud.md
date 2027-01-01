# 第4工程 第6弾　決済前Workerと性能測定

## A　変更前の確認
基準288d314。既存のローカルDocker結果はクラウドの実測に混ぜない。amuhon-staging に限定してCloud Run Jobs、Scheduler、Artifact Registry、WIFとDBキューの構成・状態を読み取る。課金対象の新設、権限・設定変更、起動、注文登録を行う前に承認範囲を確認する。

### 読み取り結果と停止地点
- amuhon-staging 東京。Cloud Run は amuhon-pdf-renderer（入金後 --run-queue-once、2 vCPU・4 GiB、1タスク、1200秒、再試行0）と amuhon-order-notification-worker のみ。両者の直近実行は失敗の履歴。再実行なし。対応するSchedulerは30分・5分間隔で共に停止中。既存の東京Dockerリポジトリ amuhon-pdf-renderer あり。グローバルWIFプールなし。
- staging Supabase は決済設定がテスト、preprint_jobs 2件、queued/rendering 0件。起動予約RPCと90秒制限あり。ローカルの amuhon-preprint:afc9f4a は amd64。前回の52ページ・1,980円、62.4秒／49.7秒はローカル実行の参考値のみ。
- Aは新設承認待ち。B・Cの実行なし。新規注文・ジョブ・課金リソース・権限や設定の変更なし。既存データ保持。以下はコードと料金資料からの調査。

追加の読み取り予定　Vercelの対象プロジェクトとPreview有無のみ。ローカル /create は 127.0.0.1:3001 でHTTP 200。
接続中のVercel 1チームのプロジェクト一覧は0件。別チーム・閲覧権限・未作成の区別は未確定。ローカルにも .vercel/project.json なし。新規プロジェクトや契約は作成しない。

## A・B　承認後の配置と再開順
1. 対象の非公開Vercel Previewと権限を確認。料金計算機とBilling、月500円通知（停止機能なし）、既存Secretと前回失敗ログ、キュー残数、テストモード固定を再確認。自動デプロイ・既存Job・契約は変更しない。
2. 既存東京リポジトリに検証済みイメージを別名で追加しdigest固定。専用 amuhon-preprint を1タスク・並列1、2 vCPU・4 GiB、一時ディスク1 GiB案、1200秒、基盤再試行0で新設。--run-preprint-once、AMUHON_PDF_QUEUE=preprint-v1、AMUHON_PDF_QUEUE_ENABLED=true、AMUHON_PREPRINT_LIMIT=1、AMUHON_PDF_WORKER_BROWSER_MODE=pinned。SUPABASE_URLとAMUHON_PDF_QUEUE_PROJECT_REFはstaging一致必須。専用実行SAにはstaging DB用サービス資格情報とWorker内部認証の2 Secretだけ読み取り。Stripe鍵は渡さない。
3. lib/preprint-wake.ts はローカルで即時起動しない。Preview限定でOIDCとAMUHON_PREPRINT_WIF_AUDIENCEを設定。WIFの発行元、aud、チーム、プロジェクト、preview、信頼できるデプロイ元を制約。連携主体と別のScheduler OAuth用SAはこのJobだけ roles/run.invoker。鍵配布・引数上書きなし。保護された検証用Previewだけに反映する。
4. 通常は注文保存後のafterと/finalからの再通知。DB予約は注文ごと初回込み最大3回、90秒以上、未検査の有効draftかつqueuedまたはリース切れのみ。実生成上限3回、30分リースと排他、試行別保存、旧版・遅延完了拒否は別制御。1タスク指定だけでは複数実行を防げない。専用Schedulerから同Jobを直接呼ぶ回収は試験時間帯のみ有効化後停止。通常試験では停止し、起動失敗・画面離脱・競合・中断後の期限切れ・編集を別に検証。1実行1件、空でも課金。既存ポーラーは流用しない。

## C　未実測
50前後は地獄変を候補とし、100・250前後と正確に500は実作品で事前に組み、作品ID・版・順序・植物版画緑・イメージを記録。各2回を独立した通常の新規注文で実施。初回と直後を分け、再利用・起動温度を推定で断定しない。各開始前後に注文ID・実行ID・試行・異常を追記。価格確定、配送先、最終価格、sandbox遷移まで。支払いなし。
- ブラウザーの遷移→確定額、DB登録→実行作成、起動→初回ログ、claim→本文→表紙→検査→保存→DB完了→画面反映を時刻対応。lib/pdf-renderer-worker.ts のBODY_RENDER区間は組版とPDF出力を含み、個別時間には追加計測が必要。ログの欠測は未取得とする。Storageのバイト数、DBの確定ページ・価格版、実行別のメモリピーク・CPU使用量を確認し、割当課金秒と区別。

## D　予算検討用の仮定（実測・請求ではない）
[東京 Tier 1](https://cloud.google.com/run/docs/locations) の [Jobs](https://cloud.google.com/run/pricing) 標準USD、1タスクの課金秒を t（最低60）として 0.000018×2t + 0.000002×4t。60秒で0.00264、120秒で0.00528、1200秒で0.0528。8回で0.02112～0.4224（各60～1200秒の場合、請求上限ではない）。再試行・再生成も別加算。ページ別単価は測定後に置換。
毎回120秒と仮定した月間例。生成数は購入冊数÷購入率の期待値。無料枠は他用途ゼロで24万vCPU秒・45万GiB秒が全て残る場合。回収と周辺費用は別。

|購入冊数|購入率|生成数|枠前USD|枠後USD|
|---:|---:|---:|---:|---:|
|30|100%|30|0.1584|0.0000|
|30|50%|60|0.3168|0.0000|
|30|30%|100|0.5280|0.0000|
|30|10%|300|1.5840|0.0000|
|100|100%|100|0.5280|0.0000|
|100|50%|200|1.0560|0.0000|
|100|30%|333.33|1.7600|0.0000|
|100|10%|1000|5.2800|0.0600|
|300|100%|300|1.5840|0.0000|
|300|50%|600|3.1680|0.0000|
|300|30%|1000|5.2800|0.0600|
|300|10%|3000|15.8400|10.6200|

- [Scheduler](https://cloud.google.com/scheduler/pricing) は停止中も月約0.10ドル/件、請求先全体で3件まで無料。仮に30分毎30日空振りなら1,440実行、最低3.8016ドル枠前。無料枠は通常実行と合算。常時有効化は提案しない。
- [Artifact Registry](https://cloud.google.com/artifact-registry/pricing) は共有0.5 GiB無料後、増分1 GiB月あたり約0.10ドル。圧縮・重複排除後の増分は未確認。[Supabase](https://supabase.com/pricing) は契約枠と保存期間次第（Pro例100 GB超は0.0213ドル/GB月）。削除保留中は蓄積。外向き通信・一時ディスク・ログ・Secret・Preview・為替・税・実請求は未算入。

### 本文先行と画面（調査のみ）
本文→実ページで表紙→検査の順で分離点あり。ただし app/final/page.tsx は扉・奥付に書名と編者、目次・ノンブルに作品順、編者文、出典ページが関係する。表紙色だけなら本文再利用候補。表紙画面で書名を入力する段階では完成PDFより作品別の組版結果の再利用を優先する。
- 所有者・環境内の非公開キャッシュに限定。固定原文バイト・版・書誌・順序・編者文・組版設定・フォントとレンダラー版の正規化ハッシュで重複排除。完成PDFは扉・奥付等の全入力と実体ハッシュも一致必須。変更時は旧結果採用禁止、不要な待機分を中止、実行中の旧結果は隔離し削除保留。正式注文で権利・固定版を再照合し、最終品質検査とDB価格確定を省略しない。
- 短縮の理論上限は再利用可能時間と表紙編集時間の小さい方。転送・再検査・再起動で減少。表紙離脱数×先行単価、編集やり直し、キャッシュ容量と保存期間が増分。専用キュー・版管理・分割組版は変更大。測定後に判断。
- app/final/purchase-panel.tsx は確認中表示、5秒照会、失敗時再試行、確定前購入不可。長時間は同文が続く。queuedとrenderingを区別し最終確認時刻を案内可能。工程別はログを注文所有者向けの安全な状態に変換する仕組みが別途必要。架空の割合や残時間は出さない。復元は前回ローカルで確認、クラウドでは未確認。

次回は専用Job・WIF・限定Preview・時限回収と測定の承認および対象チーム特定から。第5工程へ進まない。

## 75df547 後の承認と契約確認
運営者承認済み　東京の専用Job（2 vCPU、4 GiB、20分、1タスク、基盤再試行0）、既存Registryへの追加、専用SA・WIF、非公開Preview、時間限定Scheduler、4規模各2回と復旧試験。新規有料契約・プラン変更・有料オプションは対象外。

Vercelのチーム一覧・チーム詳細・プロジェクト一覧を読み取り。接続可能な1チームはHobby、閲覧可能なプロジェクト0件。[利用規約](https://vercel.com/legal/terms)の個人または非商用利用に販売用サービスの検証が該当するとは判断できない。別の商用利用可能な既契約チームを確認、または[Pro](https://vercel.com/docs/plans/pro-plan)（月20米ドル、デプロイ1席・利用クレジット20米ドル込み、超過別）の追加承認待ち。契約変更なし。無料試用も開始しない。
- [Standard ProtectionとVercel Authentication](https://vercel.com/docs/deployment-protection) でPreviewを制限予定。本番ドメインには効かないため本番公開せず、匿名拒否と許可ユーザーの動作を実測してからstagingを接続。有料パスワード保護は想定しない。
- この区切りではクラウド変更・デプロイ・新規費用・実行・新規注文なし。専用Scheduler未作成、既存停止設定に変更なし。実測とCPU・メモリ判定は未着手。次回は対象チームの契約・権限確認後にAの配置手順へ。承認済み6項目の再承認は不要。

### 回収方式の比較（30日、30分間隔例。実測前）
- 定期起動だけでは通常も次の周期まで0～30分＋起動・処理時間。実装は簡単だが1回1件で滞留しやすい。全空振りなら月1,440回、CPU・メモリ最低3.8016米ドル、無料枠が全て残れば0。
- 待機時だけの起動は30分毎に認証付き軽量照会を行う想定。空Worker費用0、照会基盤費別。検出遅れは同様。期限切れリースも対象とし排他・起動失敗の監視が必要。現行のScheduler直接起動では判定できない。
- 初期少量時は即時起動＋低頻度の直接回収を推奨。通常は周期待ちなし、画面離脱時も次回回収可能。例として60分毎なら全空振りで月720回、最低1.9008米ドル、全枠残なら0。異常終了時はリース残時間も加算。待ち時間優先なら30分案と比較し、空実行が負担なら補助経路だけ軽量照会に変更。いずれも通常生成費・Scheduler登録料・その他費用は別、無料枠は合算。今回は常時設定なし。

## 再開　単体試験をPreviewと分離
変更前再確認。東京stagingのJob・実行・イメージ・SA・IAM・WIF・Scheduler・Secret名、Supabaseキュー、Vercelチームと契約を照合。重複起動なしを確認するまで実行しない。

確認結果　HEAD 75df547、前回の契約・回収比較の未コミット追記を継承。Vercel madhouse202-7974 はHobby、閲覧プロジェクト0。stagingは旧2Jobのみ、直近実行終了、両Scheduler停止。専用SA・projectレベルのpreprint指定・WIFプールなし。Registry内は旧2パッケージのみ。専用DBジョブはready 2件（cancelledとready_for_payment）、未処理0。測定なし。次は既存ローカルイメージ951fde6eの安全確認と専用イメージ追加、実行SA新設の順。
イメージ設定に認証情報なし、実行入口・gcloud helper確認。既存Secret双方v1有効。実行Dockerなし。既存東京Registryへ専用タグ afc9f4a のみpush開始。
Registry転送中。専用実行SA amuhon-preprint-worker の作成開始。鍵発行・プロジェクト単位付与なし。
実行SA作成成功。staging-supabase-secret-keyとpdf-worker-internal-authの2 Secretだけに専用SAの読み取り付与開始。
2 Secret付与とも成功。次に前回のローカル検証用アプリで実作品のページ候補を確認。事前検査は /api/orders を遮断しDB注文を作らない。
事前確認1回目は /api/works?browse=discover が500（11.3秒）、登録0。青空文庫公式ZIPは200、stagingは認証なし401、同じローカルAPIは再確認200。原因未確定、権利照合等の変更なし。
事前確認　坊っちゃん160、銀河鉄道の夜78。作品別組版から地獄変52、銀河鉄道の夜＋走れメロス96、地獄変＋斜陽＋蜘蛛の糸252、坊っちゃん＋人間失格＋斜陽498に編者文前後各1ページを添える500を候補とする。500も注文登録遮断のままブラウザー確認。
Registry push成功 sha256:951fde6e5ef8d19e2dcf729aae6788b216c44b033defc863715b596cab30f6be。東京 amuhon-preprint を上記digestと専用SA・両v1、承認構成・一時1Giで作成開始（起動なし）。
Job作成成功。500候補は上記3作＋冒頭・末尾でブラウザー組版500を確認（登録0）。検証前にJob設定、専用キュー、IAMを再確認。
52a 開始前。実作品 地獄変、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
52a 9f812e29-2778-413f-a4d6-ceeafe0246b3 queued 1件、試行0。Cloud Run単体を1回起動する。
52a 起動受付 amuhon-preprint-vlwfh、再投入禁止。
52a 実画面で確定52ページ1,980円、配送前・購入不可、価格照合・検査済。02:20:46.703Z決定→02:22:48.227Z表示確認121.5秒（手動起動待ち込み）。{"order_id":"9f812e29-2778-413f-a4d6-ceeafe0246b3","state":"ready","attempts":1,"declared":52,"pages":52,"yen":null,"pdf":1473016,"png":9608753,"created_at":"2026-12-31 02:21:12.217317+00","files_validated_at":"2026-12-31 02:22:42.290022+00"}
52b 開始前。実作品 地獄変、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
52b 53d83d13-10a3-4394-b905-ad2bbf3e51df queued 1件、試行0。Cloud Run単体を1回起動する。
52b 起動受付 amuhon-preprint-b4qwl。再投入禁止。
52b amuhon-preprint-b4qwl 2026-12-31T02:23:57.021Z 決定→2026-12-31T02:25:09.287Z 画面確認、1980円。価格照合OK。{"order_id":"53d83d13-10a3-4394-b905-ad2bbf3e51df","state":"ready","attempts":1,"declared":52,"pages":52,"yen":null,"pdf":1473016,"png":9608753,"created_at":"2026-12-31 02:24:05.118274+00","files_validated_at":"2026-12-31 02:25:05.139059+00"}
500a 開始前。実作品 坊っちゃん 人間失格 斜陽、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
500a a22c7a58-ca86-4aef-bf19-89c633564f83 queued 1件、試行0。Cloud Run単体を1回起動する。
回収準備。専用Scheduler用SA amuhon-preprint-scheduler を鍵なしで作成し、当該Jobだけroles/run.invokerを付与予定。既存の停止中Schedulerは変更しない。
500a 起動受付 amuhon-preprint-6d8x4。再投入禁止。
Scheduler用SA作成成功。専用Jobへの実行権限付与開始。
専用JobへのScheduler用SA invoker付与成功。定期実行はまだ未作成。
500a amuhon-preprint-6d8x4 2026-12-31T02:26:09.862Z 決定→2026-12-31T02:28:06.616Z 画面確認、4780円。価格照合OK。{"order_id":"a22c7a58-ca86-4aef-bf19-89c633564f83","state":"ready","attempts":1,"declared":500,"pages":500,"yen":null,"pdf":3789634,"png":9671159,"created_at":"2026-12-31 02:26:25.174646+00","files_validated_at":"2026-12-31 02:28:04.574054+00"}
500b 開始前。実作品 坊っちゃん 人間失格 斜陽、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
52aのみ、前回と同じテスト限定サーバー・staging決済設定1件live=falseを確認。通信断、復元、架空配送先、価格、Stripeテスト画面への遷移を検証。支払操作はしない。
52a 通信断1回→再照会・再読込で復元、注文追加0。配送先登録、最終確認1,980円一致、同意前進行不可、Checkout 200、02:29:13.609Z Stripe cs_test へ遷移1回、支払いなし。7秒後のStripeページ本文からの金額取得は未確認。
500b 9e227555-4990-4d34-934a-6bcf339126cd queued 1件、試行0。Cloud Run単体を1回起動する。
500b 起動受付 amuhon-preprint-wd2gb。再投入禁止。
500b amuhon-preprint-wd2gb 2026-12-31T02:29:08.652Z 決定→2026-12-31T02:31:11.978Z 画面確認、4780円。価格照合OK。{"order_id":"9e227555-4990-4d34-934a-6bcf339126cd","state":"ready","attempts":1,"declared":500,"pages":500,"yen":null,"pdf":3789634,"png":9671159,"created_at":"2026-12-31 02:29:32.973117+00","files_validated_at":"2026-12-31 02:31:06.635262+00"}
96a 開始前。実作品 銀河鉄道の夜 走れメロス、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
500bも1試行で完了。Cloud Run実行開始→終了は52a/b 39.217/41.844秒、500a/b 87.368/73.199秒。96候補はプレビュー到達後に登録を確認できず、既存の組版チェックでの停止を切り分ける。登録を遮断した検査用ブラウザーを使用。
事前組版98ページ、銀河鉄道の夜（048222）48・51ページなどの未解決外字で正常に停止、注文0。安全条件を維持して100前後は地獄変＋走れメロス＋羅生門＋鼻の94候補に変更。
252a 開始前。実作品 地獄変 斜陽 蜘蛛の糸、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
再開131e524　252a登録前記録まで確認。実行履歴・キュー・構成・Vercel契約の読み取りを先行。
再開照合　52/500各2件のみready、実行終了4件、稼働0。252aは選書500で登録0。Registry固定digest、実行SA、2CPU/4Gi、Scheduler用SAのJob単独invoker維持。既存Scheduler停止、専用未作成、WIFなし、Hobby・0件。252aの未登録から再開。
252a 開始前。実作品 地獄変 斜陽 蜘蛛の糸、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
252a 83adc01b-696e-4ab5-bbdb-e10ba9eea780 queued 1件、試行0。Cloud Run単体を1回起動する。
252a 起動受付 amuhon-preprint-lngnf。再投入禁止。
252a amuhon-preprint-lngnf 2026-12-31T07:34:16.859Z 決定→2026-12-31T07:35:57.164Z 画面確認、3180円。価格照合OK。{"order_id":"83adc01b-696e-4ab5-bbdb-e10ba9eea780","state":"ready","attempts":1,"declared":252,"pages":252,"yen":null,"pdf":2698882,"png":9647743,"created_at":"2026-12-31 07:34:35.75876+00","files_validated_at":"2026-12-31 07:35:50.353945+00"}
252b 開始前。実作品 地獄変 斜陽 蜘蛛の糸、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
252b 2cf1605c-397b-4624-809b-f32b7aad0924 queued 1件、試行0。Cloud Run単体を1回起動する。
252b 起動受付 amuhon-preprint-tbk2h。再投入禁止。

### 前半4回の実行ログ保存
Cloud Run作成→開始、開始→終了、作成→APP_SERVER_START、本文全体、うちレイアウト待ち、うちPDF出力、表紙、検査、保存＋DB確定（秒、後二者の保存とDBは分離不能）。実行ID末尾で照合。
- wd2gb / 3.272 / 73.199 / 9.251 / 50.588 / 5.714 / 14.878 / 1.964 / 1.041 / 2.291
- 6d8x4 / 2.726 / 87.368 / 15.566 / 54.887 / 6.018 / 15.345 / 2.066 / 1.055 / 2.595
- b4qwl / 4.102 / 41.844 / 16.284 / 10.873 / 2.73 / 1.088 / 1.891 / 0.928 / 2.854
- vlwfh / 30.004 / 39.217 / 38.286 / 10.805 / 2.506 / 1.116 / 2.045 / 0.998 / 2.325

Registry全体は4174.523→5036.807 MB、イメージ単独のmanifest上のサイズ1,666,749,595 B。共有レイヤーを含むため差分は参考。請求書未確認。
252b amuhon-preprint-tbk2h 2026-12-31T07:36:51.561Z 決定→2026-12-31T07:38:03.940Z 画面確認、3180円。価格照合OK。{"order_id":"2cf1605c-397b-4624-809b-f32b7aad0924","state":"ready","attempts":1,"declared":252,"pages":252,"yen":null,"pdf":2698882,"png":9647743,"created_at":"2026-12-31 07:36:58.750998+00","files_validated_at":"2026-12-31 07:38:00.747373+00"}
94a 開始前。実作品 地獄変 走れメロス 羅生門 鼻、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
運営者からmadhouse202-7974のVercel Pro基本契約（月20米ドル＋超過、有料オプションなし）、支出管理の確認、非公開Preview接続の承認あり。契約変更未実行。本番禁止継続。
94a eb6aee5f-dc36-420c-8b14-59132ef15963 queued 1件、試行0。Cloud Run単体を1回起動する。
94a 起動受付 amuhon-preprint-2knpt。再投入禁止。
94a 要確認 failed
94a 07:39:12.921Z決定→07:40:12.579Z失敗案内。2knptはLAYOUT_PAGE_COUNT_FAILURE、DB page_count_mismatchで1回終了、価格未確定・購入不可・再試行案内。手動再投入なし。別の実作品で100前後の正常測定と回収を試す。
94aはfailedのまま保全、未処理と混同しない。100前後は地獄変・走れメロス・高瀬舟・注文の多い料理店で102候補。初回単体、次は回収を兼用。
102a 開始前。実作品 地獄変 走れメロス 高瀬舟 注文の多い料理店、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
102a a1df0ad8-a1c2-462a-ac5f-ab01933ca7de queued 1件、試行0。Cloud Run単体を1回起動する。
102a 起動受付 amuhon-preprint-pqgm2。再投入禁止。
102a amuhon-preprint-pqgm2 2026-12-31T07:42:44.057Z 決定→2026-12-31T07:43:48.870Z 画面確認、2280円。価格照合OK。{"order_id":"a1df0ad8-a1c2-462a-ac5f-ab01933ca7de","state":"ready","attempts":1,"declared":102,"pages":102,"yen":null,"pdf":2090646,"png":9627636,"created_at":"2026-12-31 07:42:49.445214+00","files_validated_at":"2026-12-31 07:43:44.779779+00"}
102b 開始前。実作品 地獄変 走れメロス 高瀬舟 注文の多い料理店、専用プロファイルで1件登録予定、staging専用キューを確認後に単体実行。
102b ec394778-fb3c-40f7-9dd9-b4ede54b80dc queued 1件。専用Scheduler amuhon-preprint-recoveryをUTC特定月日・時分だけに限定し作成開始。手動起動なし。
専用Scheduler作成成功 UTC 47 7 31 12 *、同一日1回に限定。試験後の停止を同プロセスで実施。
限定試験時刻経過、専用Schedulerをpause開始。
専用Scheduler PAUSED確認。実行結果照合へ。
102b Scheduler  2026-12-31T07:44:48.496Z 決定→2026-12-31T07:47:39.268Z 画面確認、2280円。価格照合OK。{"order_id":"ec394778-fb3c-40f7-9dd9-b4ede54b80dc","state":"ready","attempts":1,"declared":102,"pages":102,"yen":null,"pdf":2090646,"png":9627636,"created_at":"2026-12-31 07:44:55.367959+00","files_validated_at":"2026-12-31 07:47:37.254203+00"}

## B・C　実接続集計（2026-12-31）
102bは07:47:04 UTC Scheduler HTTP 200→sxjsg→ready。専用と既存2件すべてPAUSED。WIFによる即時起動、起動失敗時の再通知・同時実行・強制中断後のリース回収は未検証。単体7回とScheduler回収1回の成功、別途94ページ1失敗。全件試行1、未処理0。9注文中Checkoutは52aの1件、入金0。ready全件でDB価格関数20261213-v1と画面一致、両ハッシュ記録あり。上記JSONのyenは決済前amount_minorのためnull。非公開ファイル計97,214,938 B。実作品・植物版画緑・同一digest、注文IDと実行を分けキャッシュ流用なし。起動温度は未特定。

|試験|実行末尾|表紙決定→価格確認秒|DB登録→実行作成秒|作成→開始秒|実行秒|検査DB→画面秒|PDF B|PNG B|
|---|---|---:|---:|---:|---:|---:|---:|---:|
|52a|vlwfh|121.52|30.55|30|39.22|5.94|1473016|9608753|
|52b|b4qwl|72.27|23.14|4.1|41.84|4.15|1473016|9608753|
|500a|6d8x4|116.75|18.54|2.73|87.37|2.04|3789634|9671159|
|500b|wd2gb|123.33|26.4|3.27|73.2|5.34|3789634|9671159|
|252a|lngnf|100.31|22.5|3.63|56.84|6.81|2698882|9647743|
|252b|tbk2h|72.38|17.56|3.38|49.11|3.19|2698882|9647743|
|102a|pqgm2|64.81|18.58|2.2|43.1|4.09|2090646|9627636|
|102b|sxjsg|170.77|125.66|2.89|41.76|2.01|2090646|9627636|

ローカル3001のブラウザーで決定直前から価格確認まで。人手の起動準備、試験処理とポーリング遅延を含む。実行終了より先に画面へ反映可能。後半の工程別秒は前半と同じ列順。
- sxjsg / 2.889 / 41.76 / 13.085 / 13.101 / 2.841 / 1.739 / 2.029 / 0.976 / 2.506
- pqgm2 / 2.203 / 43.1 / 13.018 / 13.664 / 3.021 / 1.682 / 1.896 / 0.952 / 2.61
- tbk2h / 3.376 / 49.113 / 13.623 / 21.605 / 3.676 / 5.08 / 2.026 / 1.071 / 3.98
- lngnf / 3.627 / 56.836 / 16.897 / 24.438 / 3.834 / 5.002 / 2.024 / 0.991 / 2.496
- 94aは実行35.569秒、lib/local-final-pdf.ts のcomposedPageCount検査で終了。Worker側実数と原因は既存ログで特定不能。次回同じ4作品の出典ページ数、作品別ページ数、実測フォント差を隔離比較。自動再投入しない。
- 500の本文50.6～54.9秒中、レイアウト待ちは5.7～6.0秒（純組版時間ではない）、PDF約15秒。他のフォント検査等も含む。先行組版のみで全体を短縮する余地は未確定。離脱・再編集1回につき別タスク最低0.00264ドルとキャッシュ費用が増えるため実装見送り。画面は待機/生成/再照会と最終確認時刻の表示案を維持。
- Monitoring 02:28 UTCの500aはメモリ標本平均約0.95GiB、CPU利用率標本平均32.8%。ピークと実消費積算は未取得。短い実行の課金メトリクスは最低60秒を反映せず実請求額不明。500が2回正常なので2CPU/4GiBを維持、縮小判断は保留。

## D　測定後の試算
実行開始→終了を0.1秒切上げ・最低60秒で近似。CPU・メモリ割当換算は52～252が120 vCPU秒・240 GiB秒（0.00264ドル）、500平均160.6 vCPU秒・321.2 GiB秒（0.003533ドル）。9回合計約0.02555ドル、無料枠が残れば0。再生成は同単価加算。月間表は各規模だけを販売した場合のUSD枠前 / 全枠あり。未購入分は生成数－販売数に単価を掛ける。

|販売|購入率|生成|52|102|252|500|
|---:|---:|---:|---:|---:|---:|---:|
|30|10%|300|0.792 / 0.000|0.792 / 0.000|0.792 / 0.000|1.060 / 0.000|
|30|30%|100|0.264 / 0.000|0.264 / 0.000|0.264 / 0.000|0.353 / 0.000|
|30|50%|60|0.158 / 0.000|0.158 / 0.000|0.158 / 0.000|0.212 / 0.000|
|100|10%|1000|2.640 / 0.000|2.640 / 0.000|2.640 / 0.000|3.533 / 0.000|
|100|30%|333.3|0.880 / 0.000|0.880 / 0.000|0.880 / 0.000|1.178 / 0.000|
|100|50%|200|0.528 / 0.000|0.528 / 0.000|0.528 / 0.000|0.707 / 0.000|
|300|10%|3000|7.920 / 2.700|7.920 / 2.700|7.920 / 2.700|10.600 / 5.380|
|300|30%|1000|2.640 / 0.000|2.640 / 0.000|2.640 / 0.000|3.533 / 0.000|
|300|50%|600|1.584 / 0.000|1.584 / 0.000|1.584 / 0.000|2.120 / 0.000|

Scheduler登録は共有3件以内なら無料。空実行回避は通常即時＋補助の軽量キュー照会を推奨。Registry増分が継続すれば約0.08ドル/月枠外、保存分はSupabase Pro超過換算約0.0021ドル/月。転送・一時ディスク等と実請求は別。上記Vercel料金も別。
次はVercelの契約表示・支出管理確認、基本プランのみ承認済み。変更前に対象を再確認。非公開PreviewとWIF連携は未実施。

## 7f7f530から再開
契約変更前にチーム、プロジェクト、専用Job・キュー・WIFとSchedulerの現況を確認する。既存試験は再実施しない。
Vercel APIで対象チームHobby・閲覧プロジェクト0、Preview・環境変数なし。WIFなし、起動権限は専用Scheduler SA。全Scheduler PAUSED。staging全期間ready10・failed1、待機/生成0。Pro基本1席のみの手続きに進む。
対象チーム madhouse202-7974 のBillingで支払方法未登録を確認。Pro単体（Token Passなし、CDN追加0、即時20 USD、以降月20 USD＋超過・適用税）を選択した段階。契約未送信。運営者がChromeで支払い情報を入力する必要あり。追加契約・起動・デプロイなし。
月間概算は上表の各セル両側にPro基本20 USDを加算。購入率10/30/50%・各規模を通じ、30冊で20.16–21.06 / 20、100冊で20.53–23.53 / 20、300冊で21.58–30.60 / 20–25.38 USD（Cloud Run無料枠前 / 全枠利用可能時）。Vercel超過、CDN段階変更、税、前述の周辺費は別。実請求未確認。
次回は契約状態を再照合し、Pro反映後にSpend Managementの通知・超過・停止条件、追加オプションを確認。Git連携時の本番自動公開を防ぎ、Preview認証・staging専用変数・WIFを限定設定後、Web即時起動とスマホ本棚を検証する。
## ef5cc13以後のPreview構築
運営者がPro、月5 USD追加予算と通知・停止設定を完了。チームPro・既存プロジェクト0を確認。まずGit未接続のamuhon-stagingを作成し保護状態を確認。本番デプロイなし。
amuhon-staging作成済。Vercel Authentication enabled / preview。未デプロイ。次にCLI認証有無・WIF接続条件を確認。
Scheduler3件PAUSED、直近sxjsg成功、既存WIF poolなし。Vercel側のGitHub namespaceは0件。専用プロジェクトのteam issuer有効化、専用pool/providerをチーム・プロジェクトID・preview subject一致限定で構成する。
Vercel team issuer設定要求成功。GCP amuhon-vercel-preview / vercel作成済み。次に条件を再読し専用Jobだけに起動権限を付与。CLI未ログインのため秘密値登録には端末認証が必要。
providerの条件、issuer、subject mapping、ACTIVEを照合しamuhon-preprintのみにroles/run.invoker付与済み。長期鍵なし。実トークン交換と自動起動は未検証。次はCLI認証、Preview限定の変数登録と保護確認。
CLI認証待ちの間、Preview限定で非秘密のtestモード・決済前生成フラグ・WIF audienceを設定する。
4変数すべてpreviewのみ登録成功、失敗0。本番未変更。Edge「Authorize App」でCLI認証待ち。認証後、stagingの許可した変数のみ転送し、ORDER_APP_ORIGINは実際の保護済みPreview URLと一致させる。
前回CLI認証は終了コード1、whoami未認証。端末認証のみ再開。
端末認証成功、whoami・project inspect ID一致、Preview保護有効。staging URL一致・Stripe test鍵を確認。Preview限定で必要な環境変数をCLI標準入力で追加。メール鍵・管理者・本番情報は転送しない。GitHub連携が未認可のため確定commitのgit archiveでPreviewのみ配備予定。
一括受付失敗後、未反映を確認して個別登録成功。全12件preview限定、機密4件sensitive。e6f623dの追跡アプリファイルのみを一時ディレクトリから--target previewでビルド。成功後、保護状態と専用aliasを確認する。
初回 --target preview はCLIが「初回はProduction」と拒否。--prodは実行せず、初回Preview可否を確認。
Vercel公式 https://vercel.com/docs/deployments/environments#first-deployment とAPIで初回Production必須・現デプロイ0を確認。staging DBはtest、ready10 failed1、queued/renderingなし。初回限定でアプリなし・ドメイン割当なし・認証保護の404のみ配置する案を運営者へ提示。回答まで実行禁止。承認後は初回配備結果と保護・aliasなしを検証し、既存の抽出済みソースでPreviewに進む。
## 427f987以降
運営者が初回のみ空404のProduction扱いを承認。amuhon-staging ID一致・デプロイ0・preview認証有効・12変数全てpreview限定を再確認。隔離した静的404のみを--prebuilt --prod --skip-domainで配置し、保護とaliasとファイルを検査する。
初回dpl_D2x4CGiLbFPk8gzvzXUGawCcdurs READY。APIファイル一覧はconfig.jsonとstatic/404.htmlの2件のみ、alias 0、Production変数0。匿名GET /、/api/orders、/create は全て404。/の匿名応答は35バイトで配置した空404と一致し、認証前に配信された。ssoProtection.deploymentType=preview では初回Production固有URLが保護されていない。承認条件により本体配備前に停止。追加課金操作・Worker起動なし。
次回はVercel AuthenticationのStandard Protection（production domains以外）を無償範囲で確認し、初回固有URLが匿名アクセスで認証を要求すること、aliasなしを実測してからPreviewへ。初回配置の再実行禁止。Web待ち時間・スマホ・WIFトークン交換は未測定。2 vCPU/4 GiB維持、先行生成保留、待機表示は後日。
月額モデル例（USD、実契約・実請求とは区別）上表にVercel20、Supabase Pro 1プロジェクト25、Registry増分0.08を加算。Resend無料枠（月3000/日100以内）、Scheduler共用3件以内、Storage 100GB・Supabase転送250GB以内と仮定。販売30/100/300冊、購入率10～50%でCloud Run無料枠前45.24～46.14 / 45.61～48.61 / 46.66～55.68、同全枠あり45.08 / 45.08 / 45.08～50.46。500ページ3000回でPDF+PNGだけで月約40.4GB増、削除保留で累積。超過、追加DB、GCP転送、ドメイン、決済手数料、税等は別。https://supabase.com/pricing https://resend.com/pricing
## ef63ea1以降
Standard Protection変更承認。デプロイ1件・全12変数Preview限定・旧preview設定を確認。amuhon-stagingのみssoProtectionをall_except_custom_domainsに変更し初回固有URLを検査する。Productionドメインは対象外のため割り当てない。
Standard Protection有効。初回匿名 /、/create、/api/orders 302、/とAPIの転送先はVercel認証。CLI認証後は双方404で空ページ一致。次にef63ea1追跡アプリだけを新規隔離ディレクトリから--target previewで配備。
Preview pw1kijwza受付。ビルド結果確認後、ORDER_APP_ORIGIN用のPreview専用aliasの保護を検査。
Preview dpl_D748w8hRafYHkx2daHeXWAmBqzZh READY、固有URL匿名3経路302。Productionに触れず、このPreviewにのみ注文Originと同じ専用vercel.app aliasを割り当てる。
Preview https://amuhon-stg-e6f623d-madhouse202-7974.vercel.app 匿名3経路302、/と/api/ordersはログイン転送を確認。CLI認証後200・405。短期OIDCあり。次は既存ブラウザー試験をPreview専用で実行。
staging ready10 failed1 待機0。保護されたPreviewで地獄変1作品を新規1回、ブラウザーからのみ生成依頼予定。手動起動なし。
Preview web8a /create 200、/api/works 500（iad1、SELLABLE_CATALOG_LOOKUP_FAILED）、選書前停止、注文・起動0。権利照合を維持してAPI再照会。
browse=discover再照会200（14.43秒）。登録前のため同じweb8a試験を再開。
web8a地獄変・植物版画緑。02:24:02.480 UTC決定、02.918 /final、購入不可、15.352注文201 b385a3b2-3ab2-4dca-a2ca-cad19465c7ce、16.278 queued。再登録禁止。
中断後web8aの既存試験終了0を回収。注文1件・wake_count 1・attempts 1・ready、両hashあり、稼働待機0。02:24:54.736検査完了、58.861 filesVerified・priceConsistent true、58.900購入ボタン表示。52ページ1980円、決定から56.42秒（/final応答から55.98秒）。次は同じプロファイルと注文ID限定で再読込、配送先ダミー、Stripe test画面遷移のみ。
amuhon-preprint-vm45p 02:24:20.465～02:25:03.940 UTC、43.475秒、1成功。注文登録→実行開始5.33秒。/Jobs.RunJobログで同実行名とamuhon-vercel-previewを同時確認（principalSubject直読では判定不可）。WIF ACTIVE・専用Job IAM対象一致、全Scheduler PAUSED。Storage PDF 1438738、PNG 9608753 bytes。web8a復元で通信断から復旧・再読込・ダミー配送先確定。復元時のfinalAt未設定タイマーは集計対象外。
最終確認でタイムアウト、決済試行0件。12変数にSTRIPE_WEBHOOK_SECRETがなく、stripe-mode.tsのreconcileでunknownとなる。既存のテスト環境の署名設定のみPreview sensitiveへ追加し同一ソースを再配備、既存注文を再開。Stripe側エンドポイント変更なし。
Preview限定登録成功。設定反映のため同一ef63ea1をPreviewに再ビルドする。
qoxvo899x受付。Web生成とWIF確認は完了。未完了は新ビルド保護確認、Preview alias切替、/orderからweb8aの保存済み配送先で最終確認・テストCheckout。
qoxvo899x READY、Preview限定13件、固有URL匿名3経路302。既存のPreview専用aliasをこのビルドへ切り替える。
alias切替済、匿名はトップと注文APIで認証転送、認証後200/405。web8aを再開、決済入力は行わない。
配送確定済みの同一注文を復元。確認52p 1980円、未同意時無効、同意後Checkout200・cs_test_に遷移。DB session1 dispatch1 live=false、両hash一致。7秒後の価格文字列未検出につき既存セッションに限りsandbox読取・表示確認を行う。
Stripeテストアカウント一致。client_reference_idとmetadata.order_id一致1件、open / unpaid / livemode=false、1980 JPY。checkout.stripe.comの同一既存セッションを隔離ブラウザーで再表示し金額確認。決済操作なし。生成・決済試行追加なし。第6弾のWeb連携確認完了。
運営者確認URL https://amuhon-stg-e6f623d-madhouse202-7974.vercel.app/create （PC停止可、同チームのVercelアカウントで認証。下書きはブラウザー別。実機未確認）。初回本棚500の原因未確定。再発時は時刻と/api/worksログを照合。発送目安のPreview設定は未設定。性能・費用は既存表を使用、今回52pのCloud Run単体追加分は枠前約0.00264 USD。実請求未確認。Scheduler停止維持、追加契約なし。第5工程へ進まず確認待ち。
