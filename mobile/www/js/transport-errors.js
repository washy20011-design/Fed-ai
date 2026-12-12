import {StreamError} from './sse.js';

// Inspect native exception metadata, but expose ONLY fixed allowlisted descriptions.
// Plugin exception messages may contain URLs, credentials or request data.
export function nativeTransportError(error){
 if(error instanceof StreamError)return error;
 if(['native_too_large','native_request','native_protocol','native_unavailable'].includes(error?.code))return new StreamError(transportReason(error),error.code);
 const detail=[error?.code,error?.name,error?.message].filter(x=>typeof x==='string').join(' ').slice(0,16384);
 let code='native_network';
 if(/UnknownHostException|Unable to resolve host|ENOTFOUND|EAI_AGAIN|getaddrinfo/i.test(detail))code='native_network_dns';
 else if(/SSLHandshakeException|SSLPeerUnverifiedException|CertPathValidatorException|Trust anchor|CERTIFICATE_VERIFY_FAILED|certificate verify|SSLProtocolException/i.test(detail))code='native_tls';
 else if(/SocketTimeoutException|ETIMEDOUT|timed?\s*out|timeout/i.test(detail))code='native_timeout';
 else if(/OutOfMemory|heap space|allocation failed|Invalid string length|Maximum call stack/i.test(detail))code='client_memory';
 else if(/ECONNRESET|connection reset|unexpected end of stream|broken pipe|SocketException/i.test(detail))code='native_network_reset';
 else if(/ConnectException|ECONNREFUSED|ENETUNREACH|No route to host|Failed to connect/i.test(detail))code='native_network_connect';
 else if(/JSONException|MalformedURLException|URISyntaxException/i.test(detail))code='native_request';
 return new StreamError(transportReason({code}),code,{retryable:/network|timeout/.test(code)});
}
export function transportReason(error){
 if(error?.status)return `HTTP ${error.status}`;
 const code=error?.code||'';
 const reasons={
  native_network_dns:'Android: не удалось определить адрес шлюза (DNS)',
  native_tls:'Android: ошибка защищённого соединения или сертификата (TLS)',
  native_timeout:'Android: истекло время ожидания шлюза',
  native_network_reset:'Android: соединение оборвалось при передаче или получении данных',
  native_network_connect:'Android: не удалось подключиться к шлюзу',
  native_network:'Android: нативный HTTP-запрос не выполнен (причина не определена)',
  native_request:'Android: ошибка подготовки нативного HTTP-запроса',
  native_unavailable:'Android: нативный HTTP-модуль недоступен',
  native_protocol:'Android: нативный HTTP-модуль не вернул корректный статус',
  native_too_large:'Ответ шлюза превышает локальный лимит 20 МиБ',
  client_memory:'Не хватает ресурсов для подготовки или передачи запроса',
  client_request:'Локальная ошибка подготовки запроса; это не подтверждённый сбой сети'
 };
 if(reasons[code])return reasons[code];
 if(/timeout/.test(code))return 'таймаут';
 if(/json|event|utf8|truncated|empty/.test(code))return 'неполный или некорректный поток';
 return 'сетевая ошибка / CORS';
}
