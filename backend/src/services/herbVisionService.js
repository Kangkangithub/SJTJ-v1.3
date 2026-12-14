/**
 * 药材图片识别服务（共享）
 * 原 routes/herb-recognition.js 中的 DashScope 调用抽到这里，
 * 供 HERB 识别页和 Agent 的 recognize_herb_image 工具共同使用。
 */
const logger = require('../utils/logger');

const DASHSCOPE_ENDPOINT = 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions';
const DEFAULT_VISION_MODEL = 'qwen3.5-omni-plus';
const DASH_SCOPE_TIMEOUT_MS = Number(process.env.DASHSCOPE_TIMEOUT_MS || 30000);

function cleanModelContent(content) {
  if (Array.isArray(content)) {
    return content.map((item) => item && (item.text || item.content) || '').join('\n').trim();
  }
  return String(content || '').trim();
}

function stripJsonFence(text) {
  return String(text || '')
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/```$/i, '')
    .trim();
}

function parseRecognitionContent(content) {
  const text = cleanModelContent(content);
  if (!text) return { herbName: '', confidence: 0 };

  const unfenced = stripJsonFence(text);
  const objectMatch = unfenced.match(/\{[\s\S]*\}/);
  const candidate = objectMatch ? objectMatch[0] : unfenced;

  try {
    const parsed = JSON.parse(candidate);
    return {
      herbName: String(parsed.herbName || parsed.name || parsed.herb || '').trim(),
      confidence: Number(parsed.confidence || 0) || 0
    };
  } catch (error) {
    return { herbName: unfenced.replace(/^药材名称[:：]?/, '').trim(), confidence: 0 };
  }
}

async function recognizeHerbBuffer(buffer, mime) {
  const apiKey = process.env.DASHSCOPE_API_KEY;
  if (!apiKey) return null;
  if (!buffer || !Buffer.isBuffer(buffer)) {
    const error = new Error('图片内容无效');
    error.status = 400;
    error.code = 'INVALID_IMAGE';
    throw error;
  }

  const safeMime = mime || 'image/jpeg';
  const base64 = buffer.toString('base64');
  const imageUrl = `data:${safeMime};base64,${base64}`;
  const model = process.env.VISION_MODEL || DEFAULT_VISION_MODEL;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), DASH_SCOPE_TIMEOUT_MS);

  try {
    const response = await fetch(DASHSCOPE_ENDPOINT, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify({
        model,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'image_url', image_url: { url: imageUrl } },
              {
                type: 'text',
                text: '请识别图中的中药材名称。只返回 JSON，不要解释，格式：{"herbName":"药材名称","confidence":0到1之间的小数}'
              }
            ]
          }
        ]
      }),
      signal: controller.signal
    });

    const json = await response.json().catch(() => ({}));
    if (!response.ok) {
      logger.warn('DashScope 药材识别调用失败:', { status: response.status, requestId: json.request_id });
      const error = new Error(response.status === 401 || response.status === 403
        ? '药材识别服务鉴权失败，请检查 DashScope 配置'
        : '药材识别服务暂不可用，请稍后重试');
      error.status = 502;
      error.code = response.status === 401 || response.status === 403
        ? 'VISION_SERVICE_AUTH_FAILED'
        : 'VISION_SERVICE_UNAVAILABLE';
      throw error;
    }

    const content = json.choices && json.choices[0] && json.choices[0].message && json.choices[0].message.content;
    return parseRecognitionContent(content);
  } finally {
    clearTimeout(timer);
  }
}

module.exports = {
  recognizeHerbBuffer,
  parseRecognitionContent,
  DEFAULT_VISION_MODEL
};
