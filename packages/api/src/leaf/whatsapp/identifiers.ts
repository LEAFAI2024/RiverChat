export const whatsappGroupJidPattern = '^[0-9]+(-[0-9]+)?@g[.]us$';
export const whatsappDirectJidPattern = '^[0-9]+@(s[.]whatsapp[.]net|lid)$';
export const whatsappDirectJidRegex = new RegExp(whatsappDirectJidPattern);
export const whatsappChatJidRegex = new RegExp(
  `^(?:${whatsappGroupJidPattern.slice(1, -1)}|${whatsappDirectJidPattern.slice(1, -1)})$`,
);
