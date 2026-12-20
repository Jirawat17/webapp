// OpenAI (ChatGPT) provider cho Trợ lý AI (20/12/2026, theo yêu cầu người dùng) — gọi THẲNG OpenAI Chat Completions API
// (api.openai.com/v1/chat/completions) bằng fetch, KHÔNG SDK (không thêm dependency), cùng kiểu providerClaude trong
// troLyAiService.js: { ten, hopLeKey, chuyenTools, goiLuot, noiAssistant, noiKetQuaCongCu, loiHienThi }.
// Hỗ trợ gọi công cụ (tool calling) cho chatbot + 1 lượt cho tóm tắt / đề xuất. Mã model nhập tự do ở Settings (OpenAI đổi lineup liên tục).
// Dùng max_completion_tokens (reasoning model chỉ nhận cái này) và KHÔNG đặt temperature (reasoning model từ chối temperature != 1).
const DIA_CHI_API = 'https://api.openai.com/v1/chat/completions';
const THOI_GIAN_CHO_MS = 120 * 1000;

const ten = 'ChatGPT';

function hopLeKey(key) {
  const k = String(key || '').trim();
  if (!/^sk-[\w-]{20,}$/.test(k)) throw new Error('API key OpenAI phải bắt đầu bằng "sk-"');
  return k;
}

// CONG_CU (định dạng Anthropic: { name, description, input_schema }) -> định dạng OpenAI { type:'function', function:{ name, description, parameters } }.
function chuyenTools(congCu) {
  return (congCu || []).map(c => ({ type: 'function', function: { name: c.name, description: c.description, parameters: c.input_schema || { type: 'object', properties: {} } } }));
}

const loiApi = (thongBao, extra) => Object.assign(new Error(thongBao), { loiApi: true, ...extra });

async function goiApi({ apiKey, body }) {
  const controller = new AbortController();
  const hen = setTimeout(() => controller.abort(), THOI_GIAN_CHO_MS);
  let res;
  try {
    res = await fetch(DIA_CHI_API, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    throw loiApi(err.name === 'AbortError' ? `OpenAI quá thời gian chờ (${THOI_GIAN_CHO_MS / 1000}s).` : `Lỗi kết nối tới OpenAI: ${err.message}`);
  } finally {
    clearTimeout(hen);
  }
  const text = await res.text();
  let data;
  try { data = JSON.parse(text); } catch (e) { throw loiApi(`OpenAI trả về dữ liệu không hợp lệ (HTTP ${res.status}).`, { status: res.status }); }
  if (!res.ok) {
    const e = data.error || {};
    throw loiApi(e.message || text.slice(0, 200), { status: res.status, code: e.code || e.type });
  }
  return data;
}

// Một lượt gọi. tools rỗng -> không gửi tools (1 lượt cho tóm tắt / đề xuất).
// -> { raw (assistant message), text, toolUses:[{id,name,input}], stop:'end'|'tool_use'|'max_tokens'|'refusal', tokVao, tokRa }
async function goiLuot({ apiKey, model, system, tools, messages, maxTokens }) {
  if (!apiKey) throw loiApi('Chưa có API key OpenAI — nhập ở Settings > Trợ lý AI.');
  if (!model) throw loiApi('Chưa nhập mã model ChatGPT ở Settings > Trợ lý AI.');
  const data = await goiApi({
    apiKey,
    body: {
      model,
      max_completion_tokens: maxTokens,
      messages: [{ role: 'system', content: system }, ...messages],
      ...(tools && tools.length ? { tools } : {}),
    },
  });
  const choice = (data.choices || [])[0] || {};
  const msg = choice.message || { role: 'assistant', content: '' };
  const toolUses = (msg.tool_calls || []).map(t => {
    let input = {};
    try { input = JSON.parse((t.function && t.function.arguments) || '{}'); } catch (e) { input = {}; }
    return { id: t.id, name: t.function && t.function.name, input };
  });
  let stop = 'end';
  if (msg.refusal) stop = 'refusal';
  else if (choice.finish_reason === 'tool_calls' && toolUses.length) stop = 'tool_use';
  else if (choice.finish_reason === 'length') stop = 'max_tokens';
  const u = data.usage || {};
  return { raw: msg, text: typeof msg.content === 'string' ? msg.content.trim() : '', toolUses, stop,
    tokVao: u.prompt_tokens || 0, tokRa: u.completion_tokens || 0 };
}

// Nối nguyên khối assistant (kèm tool_calls) vào lịch sử — lượt tool_result sau phải tham chiếu đúng tool_call_id.
function noiAssistant(messages, raw) { messages.push(raw); }

// ketQua: [{ id, content (string), isError }] -> mỗi kết quả là 1 message role 'tool'. OpenAI không có cờ is_error; nội dung lỗi đã kèm sẵn.
function noiKetQuaCongCu(messages, ketQua) {
  for (const k of ketQua) messages.push({ role: 'tool', tool_call_id: k.id, content: k.content });
}

function loiHienThi(err) {
  const s = err && err.status;
  if (s === 401) return 'API key OpenAI không đúng hoặc đã bị thu hồi — kiểm tra ở Settings > Trợ lý AI.';
  if (s === 403) return 'API key OpenAI không có quyền dùng model này.';
  if (s === 404) return 'Mã model ChatGPT không tồn tại — kiểm tra lại ở Settings > Trợ lý AI.';
  if (s === 429) return 'OpenAI báo vượt giới hạn hoặc hết hạn mức (quota) — thử lại sau hoặc kiểm tra số dư.';
  if (err && err.loiApi) return 'Lỗi OpenAI: ' + err.message;
  return 'Lỗi: ' + err.message;
}

module.exports = { ten, hopLeKey, chuyenTools, goiLuot, noiAssistant, noiKetQuaCongCu, loiHienThi };
