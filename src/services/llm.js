// OpenRouter 客戶端（OpenAI 兼容的 Chat Completions 介面）。
import { tr } from '../i18n/index.js';
import { DEFAULT_SETTINGS } from '../config.js';

export class LlmClient {
  constructor({ settings, fetchImpl = globalThis.fetch }) {
    this.settings = settings;
    this.fetch = fetchImpl;
  }

  get config() {
    return this.settings.section('llm');
  }

  get enabled() {
    return !!this.config.apiKey;
  }

  /** 現在用的模型；設定裡清空了就用預設模型（空的模型名稱 OpenRouter 不接受）。 */
  get model() {
    return this.config.model || DEFAULT_SETTINGS.llm.model;
  }

  /** 模型服務的地址；「設定 › 自然語言」的 API 地址可以換成其他 OpenAI 兼容的服務。 */
  get host() {
    try { return new URL(this.config.baseUrl || DEFAULT_SETTINGS.llm.baseUrl).hostname; } catch { return ''; }
  }

  /** 錯誤訊息裡用的服務名稱：不是 OpenRouter 時寫實際的地址，免得查錯地方。 */
  get service() {
    return !this.host || /(^|\.)openrouter\.ai$/.test(this.host) ? 'OpenRouter' : this.host;
  }

  /**
   * think: false 表示這次不需要模型先思考（材料已經找好，只要照著寫）。DeepSeek 預設先思考，
   * 思考的字數算在 max_tokens 裡，上限用完時答案是空的，所以明確關掉；其他服務不傳這個參數。
   * timeoutMs：這次至少等多久（設定裡的超時更長就用設定的）。
   */
  async chat({ messages, model, temperature, json = true, maxTokens = 1500, think = true, timeoutMs = 0 }) {
    const cfg = this.config;
    if (!cfg.apiKey) throw Object.assign(new Error(tr('未配置 OpenRouter API Key')), { status: 503, code: 'llm_not_configured' });
    const body = { model: model || this.model, messages, temperature: temperature ?? Number(cfg.temperature ?? 0.1), max_tokens: maxTokens };
    if (json) body.response_format = { type: 'json_object' };
    if (!think && /(^|\.)deepseek\.com$/.test(this.host)) body.thinking = { type: 'disabled' };
    const url = `${String(cfg.baseUrl || 'https://openrouter.ai/api/v1').replace(/\/+$/, '')}/chat/completions`;
    const headers = {
      authorization: `Bearer ${cfg.apiKey}`,
      'content-type': 'application/json',
      'X-Title': cfg.appTitle || 'Supply Chain Knowledge MVP'
    };
    const publicBase = this.settings.value('server.publicBaseUrl');
    if (publicBase) headers['HTTP-Referer'] = publicBase;
    let res;
    try {
      res = await this.fetch(url, { method: 'POST', headers, body: JSON.stringify(body), signal: AbortSignal.timeout(Math.max(Number(cfg.timeoutMs) || 45000, timeoutMs)) });
    } catch (err) {
      throw Object.assign(new Error(tr('{service} 請求失敗：{error}', { service: this.service, error: err.message })), { status: 502, code: 'llm_unreachable' });
    }
    const text = await res.text();
    let data;
    try { data = JSON.parse(text); } catch { data = null; }
    if (!res.ok) {
      const msg = data?.error?.message || text.slice(0, 300);
      // 部分模型不支援 response_format：去掉後重試一次。
      if (json && res.status === 400 && /response_format|json/i.test(msg)) return this.chat({ messages, model, temperature, json: false, maxTokens, think, timeoutMs });
      throw Object.assign(new Error(tr('{service} 返回 {status}：{error}', { service: this.service, status: res.status, error: msg })), { status: 502, code: 'llm_error' });
    }
    // OpenRouter 有時以 200 返回上游的錯誤（頂層或 choices[0].error）：照樣當失敗，不要變成「空答案」
    const upstream = data?.error || data?.choices?.[0]?.error;
    if (upstream) throw Object.assign(new Error(tr('{service} 返回 {status}：{error}', { service: this.service, status: upstream.code || res.status, error: upstream.message || JSON.stringify(upstream).slice(0, 300) })), { status: 502, code: 'llm_error' });
    const content = data?.choices?.[0]?.message?.content ?? '';
    return { content: typeof content === 'string' ? content : JSON.stringify(content), model: data?.model || body.model, usage: data?.usage || null, finishReason: data?.choices?.[0]?.finish_reason || null };
  }

  async chatJson(opts) {
    const r = await this.chat(opts);
    return { ...r, json: parseJsonLoose(r.content) };
  }
}

export function parseJsonLoose(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch { /* 嘗試截取 */ }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  if (fenced) { try { return JSON.parse(fenced[1]); } catch { /* 繼續 */ } }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start !== -1 && end > start) { try { return JSON.parse(text.slice(start, end + 1)); } catch { /* 放棄 */ } }
  return null;
}
