# Annual Selections

为喜欢的动画、漫画、小说与影视各编一份年度选集。点击封面即可翻开作品与推荐语。[打开年度私选集](https://corustella.github.io/annual-selections/)

作品保存在当前浏览器。选择「导出 HTML」可将四类选集、封面与字体一起装入单个文件，离线翻阅。

## 本地预览

在项目目录运行 `node server.mjs`，然后打开 [localhost:4399](http://localhost:4399/)。

## GitHub Pages

推送到 `main` 会触发发布。`node pages/build.mjs` 生成 `dist/` 中的静态站点。线上版本从浏览器查询 Bangumi、AniList、Wikidata、Open Library 和 TVmaze。需要跨域读取的公开封面通过 [wsrv.nl](https://wsrv.nl/docs/) 取得。
