export const whatsappGroupJidPattern = '^[0-9]+(-[0-9]+)?@g[.]us$';
export const whatsappDirectJidPattern = '^[0-9]+@(s[.]whatsapp[.]net|lid)$';
export const whatsappBotJidPattern = '^[0-9]+@bot$';
export const whatsappSenderJidPattern =
  '^(?:[0-9]+@bot|[0-9]+(?:(?:\\.([1-9][0-9]{0,2}))?:(0|[1-9][0-9]{0,4}))?@(s[.]whatsapp[.]net|c[.]us|lid|hosted|hosted[.]lid))$';
export const whatsappDirectJidRegex = new RegExp(whatsappDirectJidPattern);
export const whatsappSenderJidRegex = new RegExp(whatsappSenderJidPattern);
export const whatsappChatJidRegex = new RegExp(
  `^(?:${whatsappGroupJidPattern.slice(1, -1)}|${whatsappDirectJidPattern.slice(1, -1)}|${whatsappBotJidPattern.slice(1, -1)})$`,
);
