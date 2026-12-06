import './styles/common.less';
import './styles/tailwind.css';

import { createApp } from 'vue';
import Package from '../package.json';
import ComponentProvider from './layout/ComponentProvider.vue';
import { loadAllComponents, startHtmlChangeObserver } from './loader';

(async () => {
    // 正文 HTML 可能异步插入，先监听变化再加载，避免错过后续出现的占位元素
    startHtmlChangeObserver();

    // 根据配置加载所有元素
    await loadAllComponents();

    console.log(`${Package.displayName} loaded! author: ${Package.author}. Version: ${Package.version}`);

    // 改为正式环境也挂载，主要问题是弹窗部分需要统一管理，用驾驶室的会分开技术z-index
    const componentProvider = createApp(ComponentProvider);
    document.querySelector('body')?.appendChild(document.createElement('div')).setAttribute('id', 'componentProvider');
    componentProvider.mount('#componentProvider', true);
})();
