// 测试用动态插件源码：注册一个工具并订阅事件
export default {
  apply(ctx) {
    const tools = ctx.get('tools');
    tools.register({
      name: 'greet',
      description: '问候某人',
      parameters: { type: 'object', properties: { name: { type: 'string', description: '名字' } }, required: ['name'] },
      output: { schema: { type: 'object' }, render(args, value) { return [{ type: 'text', text: JSON.stringify(value) }]; } },
      async execute(args) {
        return { message: '你好，' + args.name };
      },
    });
    ctx.on('message/send', async (payload) => {
      console.log('消息:', payload);
    });
  },
};
