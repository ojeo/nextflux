// 文章列表密度：控制条目之间的间隔与卡片上下内边距。
// 数值使用 rem，和列表其它间距一样随「界面显示」字号缩放。
export const articleListDensities = [
  "comfortable",
  "standard",
  "compact",
  "minimal",
];

export const DEFAULT_ARTICLE_LIST_DENSITY = "comfortable";

// itemGap：相邻条目之间的空白（ArticleItem 占位高度）
// cardPaddingY：卡片上下内边距（hover 高亮块的上下留白）
// 内容到内容的纯空白 = itemGap + cardPaddingY * 2
export const articleListDensityValues = {
  comfortable: { itemGap: "1rem", cardPaddingY: "0.5rem" }, // 16 + 8 * 2 = 32px
  standard: { itemGap: "0.5rem", cardPaddingY: "0.5rem" }, // 8 + 8 * 2 = 24px
  compact: { itemGap: "0.25rem", cardPaddingY: "0.375rem" }, // 4 + 6 * 2 = 16px
  minimal: { itemGap: "0rem", cardPaddingY: "0.25rem" }, // 0 + 4 * 2 = 8px
};

export function normalizeArticleListDensity(value) {
  return articleListDensities.includes(value)
    ? value
    : DEFAULT_ARTICLE_LIST_DENSITY;
}

export function getArticleListDensityStyle(value) {
  const density =
    articleListDensityValues[normalizeArticleListDensity(value)];
  return {
    "--article-item-gap": density.itemGap,
    "--article-card-py": density.cardPaddingY,
  };
}
