UPDATE `categories` SET `name` = '职场成长' WHERE `name` = '职场求职'
  AND NOT EXISTS (SELECT 1 FROM `categories` WHERE `name` NOT IN ('未分类', '已不可见', 'AI工具', '职场求职', '自媒体运营', '学习干货', '灵感收藏', '职场成长', '生活灵感', '兴趣爱好'))
  AND NOT EXISTS (SELECT 1 FROM `categories` WHERE `name` = '职场成长');
--> statement-breakpoint
UPDATE `categories` SET `name` = '生活灵感' WHERE `name` = '灵感收藏'
  AND NOT EXISTS (SELECT 1 FROM `categories` WHERE `name` NOT IN ('未分类', '已不可见', 'AI工具', '职场求职', '自媒体运营', '学习干货', '灵感收藏', '职场成长', '生活灵感', '兴趣爱好'))
  AND NOT EXISTS (SELECT 1 FROM `categories` WHERE `name` = '生活灵感');
--> statement-breakpoint
UPDATE `categories` SET `name` = '兴趣爱好' WHERE `name` = '自媒体运营'
  AND NOT EXISTS (SELECT 1 FROM `categories` WHERE `name` NOT IN ('未分类', '已不可见', 'AI工具', '职场求职', '自媒体运营', '学习干货', '灵感收藏', '职场成长', '生活灵感', '兴趣爱好'))
  AND NOT EXISTS (SELECT 1 FROM `categories` WHERE `name` = '兴趣爱好');
