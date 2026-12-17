/**
 * 轻量 DeepSeek Chat 客户端（OpenAI 兼容 /chat/completions）
 * 替代 @langchain/openai 的 ChatOpenAI，保留 .invoke(messages) → { content } 接口，
 * 以减少依赖体积并兼容 Node 18（nodejs-mobile 等移动端运行时）。
 */
const axios = require('axios');

const DEFAULT_BASE_URL = process.env.DEEPSEEK_BASE_URL || 'https://api.deepseek.com';

function createDeepSeekClient(options = {}) {
  const model = options.modelName || process.env.DEEPSEEK_MODEL || 'deepseek-chat';
  const temperature = options.temperature == null ? 0.2 : options.temperature;
  const baseURL = String(options.baseURL || DEFAULT_BASE_URL).replace(/\/+$/, '');

  return {
    modelName: model,

    async invoke(messages) {
      const apiKey = options.apiKey || process.env.DEEPSEEK_API_KEY;
      if (!apiKey) throw new Error('DEEPSEEK_API_KEY 未配置');

      const res = await axios.post(
        baseURL + '/chat/completions',
        { model, messages, temperature, stream: false },
        {
          headers: {
            Authorization: 'Bearer ' + apiKey,
            'Content-Type': 'application/json'
          },
          timeout: options.timeout || 180000
        }
      );

      const data = res.data || {};
      const choice = data.choices && data.choices[0];
      const content = choice && choice.message ? choice.message.content : '';
      return { content: typeof content === 'string' ? content : JSON.stringify(content || '') };
    }
  };
}

module.exports = { createDeepSeekClient };
