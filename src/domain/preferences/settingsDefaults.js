export const settingsDefaults = {
  lineHeight: 1.8,
  fontSize: 16,
  maxWidth: 65, // 旧版 ch 数值，仅用于兼容旧配置/备份，不再参与布局
  readingWidthMode: "fluid", // fluid（自适应，默认）、percent（百分比）、fixed（固定像素）
  readingWidthPercent: 100,
  readingMaxWidthPx: 900,
  alignJustify: false,
  fontFamily: "system-ui",
  titleFontSize: 1.6, // 标题相对于正文大小的倍数
  titleAlignType: "left",
  feedIconShape: "square", // circle, square
  useGrayIcon: false,
  sortDirection: "desc", // asc, desc
  sortField: "published_at", // published_at, created_at
  showHiddenFeeds: false,
  // session | strict | all; only affects the unread sidebar view
  unreadFeedVisibility: "session",
  markAsReadOnScroll: false,
  // immediate | onLeave | onRefresh (default): when read entries leave the unread session
  readSessionCleanup: "onRefresh",
  useThirdPartyMediaPlayer: false,
  cardImageSize: "large", // none, small, large
  articleListDensity: "comfortable", // comfortable, standard, compact, minimal
  showFavicon: true,
  titleLines: 2,
  textPreviewLines: 2,
  showReadingTime: true,
  // 自动隐藏文章列表底部筛选工具栏（收藏/未读/全部），默认启用
  autoHideArticleFilterBar: true,
  autoHideToolbar: false,
  showReadingRail: false,
  syncInterval: "15", // 添加同步间隔设置，默认15分钟
  showLineNumbers: false,
  forceDarkCodeTheme: false,
  defaultExpandCategory: false, // 默认展开分类
  showUnreadByDefault: false,
  reduceMotion: false,
  interfaceFontSize: "16",
  aiApiKey: "",
  aiBaseUrl: "https://api.openai.com/v1",
  aiModel: "gpt-4o-mini",
  aiPrompt:
    "You are a helpful assistant that summarizes articles concisely. Provide a clear, structured summary in the same language as the article. Format: just plain text, no markdown.",
};
