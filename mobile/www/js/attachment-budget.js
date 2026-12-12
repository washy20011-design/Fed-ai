import {FREE_TIER_LIMITS} from './config.js';
import {guardRequestTokenWeight,requestWeightLimit,imageWireStats,IMAGE_WIRE_LIMITS} from './token-metrics.js';
import { getModel } from './config.js';
export const MAX_ATTACHMENT_CHARS = 3200000;
export const MAX_FILE_TEXT_CHARS = 3200000;
export function attachmentTextBudget(modelOrId, { usedChars = 0, reserveTokens = 4096, routing } = {}) {
  const model = typeof modelOrId === 'object' ? modelOrId : getModel(modelOrId, routing);
  const context = Number(model?.contextWindow ?? model?.context ?? 1000000);
  return Math.max(512, Math.min(MAX_ATTACHMENT_CHARS, Math.floor(Math.max(0, context - reserveTokens) * 4 * .8 - usedChars)));

}
export function fitAttachmentText(text, budget, { fileLimit = MAX_FILE_TEXT_CHARS } = {}) {
  const limit = Math.max(0, Math.min(fileLimit, Math.floor(budget)));
  let end = Math.min(text.length, limit);
  if (end > 0 && end < text.length && /[\uD800-\uDBFF]/.test(text[end - 1])) end--;
  const visible = text.slice(0, end), remainingChars = text.length - end;
  return { text:visible + (remainingChars ? `\n[Показано ${end.toLocaleString('ru-RU')} из ${text.length.toLocaleString('ru-RU')} символов; осталось ${remainingChars.toLocaleString('ru-RU')} символов]` : ''), shownChars:end, totalChars:text.length, remainingChars, truncated:remainingChars > 0 };
}

export function assertImageRequestBudget(messages,tier='free',maxOutput=0,tools,allowUncompressed=false){
 const normalized=String(tier||'free').toLowerCase(),free=['free','none','basic'].includes(normalized),original=['pro','ultra','max','admin'].includes(normalized)&&allowUncompressed===true;
 let images=0,encodedTotal=0;const perImage=free?IMAGE_WIRE_LIMITS.freeBase64:original?IMAGE_WIRE_LIMITS.originalBase64:IMAGE_WIRE_LIMITS.paidBase64;
 for(const msg of messages)for(const part of Array.isArray(msg.content)?msg.content:[]){if(part?.type!=='image_url')continue;images++;const image=imageWireStats(part.image_url?.url||'');encodedTotal+=image.base64Chars;
  if(!Number.isFinite(image.base64Chars)||image.base64Chars>perImage)throw Object.assign(new Error(free?'Фото Free превышает 350 КБ Base64 после сжатия. Уменьшите изображение.':original?'Оригинал превышает 12 МиБ Base64. Уменьшите изображение.':'Фото превышает 1,5 МиБ Base64 после сжатия. Уменьшите изображение.'),{code:'image_payload_exceeded'});
 }
 if(free&&images>FREE_TIER_LIMITS.maxImagesPerMessage)throw Object.assign(new Error('Free: не более 3 сжатых фото за один запрос.'),{code:'image_count_exceeded'});
 if(!free&&images>6)throw Object.assign(new Error('Не более 6 фото за один API-запрос. Разделите изображения на несколько запросов.'),{code:'image_count_exceeded'});
 if(encodedTotal>(original?IMAGE_WIRE_LIMITS.totalOriginalBase64:IMAGE_WIRE_LIMITS.totalBase64))throw Object.assign(new Error('Суммарный размер изображений слишком велик. Разделите фото на несколько запросов.'),{code:'image_payload_exceeded'});
 const weight=guardRequestTokenWeight(messages,tier,allowUncompressed),extra=tools?Math.ceil(JSON.stringify(tools).length/3.2):0,limit=requestWeightLimit(tier,allowUncompressed);
 if(!Number.isSafeInteger(maxOutput)||maxOutput<1)throw Object.assign(new Error('Не задан безопасный предел ответа'),{code:'request_budget_exceeded'});
 if(!weight.ok||weight.estimatedTokens+maxOutput+extra>limit)throw Object.assign(new Error(weight.message||'Вход и максимальный ответ превышают предохранитель '+limit.toLocaleString('ru-RU')+' токенов. Уменьшите вложения.'),{code:'request_budget_exceeded'});
 return {...weight,reservedTokens:weight.estimatedTokens+maxOutput+extra};
}
