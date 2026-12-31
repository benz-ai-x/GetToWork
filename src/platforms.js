export const platforms = {
  wecom: { title: '企业微信', bundle: '@deepseek-ai/dsh-wecom' },
  feishu: { title: '飞书', bundle: '@deepseek-ai/dsh-feishu' },
}
export const providers = Object.keys(platforms)
export const endpoint = '/api/get-to-work'
