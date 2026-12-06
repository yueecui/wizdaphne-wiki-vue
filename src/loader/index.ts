import { createApp, type App } from 'vue';
import VueLazyLoad from 'vue3-lazyload';
import { setupStore } from '../stores';
import { LazyOptions } from './lazyOptions';
import type { ComponentConfig, DynamicComponent, LoaderConfig } from './loaderConfig.type';

/** 已挂载的 Vue 实例，用于在 HTML 变化时跳过或清理 */
const mountedApps = new Map<Element, App>();
/** 正在异步加载中的元素，避免并发重扫时重复挂载 */
const pendingElements = new Set<Element>();

let scanPromise: Promise<void> | null = null;
let rerunRequested = false;

/** 根据配置加载各个模块；重复调用只会补挂新增或已脱离 DOM 的目标 */
export const loadAllComponents = async (): Promise<void> => {
    if (scanPromise) {
        rerunRequested = true;
        return scanPromise;
    }

    scanPromise = (async () => {
        cleanUpDetachedApps();

        // 根据配置加载各个模块
        for (const config of getAllConfigs()) {
            if (!config.isEnabled()) continue;

            /// 执行所有先执行函数
            for (const func of config.functions ?? []) {
                if (func.timing === 'beforeAll') {
                    await func.func();
                }
            }

            /// 依次加载组件
            for (const component of config.components ?? []) {
                const targetElements =
                    component.type === 'multiple'
                        ? Array.from(document.querySelectorAll(component.selector))
                        : [getTargetElement(component)].filter((element): element is Element => Boolean(element));

                for (const targetElement of targetElements) {
                    void loadComponent(component, targetElement);
                }
            }

            /// 执行所有后执行函数
            for (const func of config.functions ?? []) {
                if (func.timing === 'afterAll') {
                    await func.func();
                }
            }
        }
    })().finally(() => {
        scanPromise = null;
        if (rerunRequested) {
            rerunRequested = false;
            void loadAllComponents();
        }
    });

    return scanPromise;
};

let htmlChangeObserver: MutationObserver | null = null;
let reloadTimer: number | undefined;

/** 开始监听正文 HTML 变化，异步插入的占位元素会被自动补挂 */
export const startHtmlChangeObserver = () => {
    if (htmlChangeObserver) return htmlChangeObserver;

    htmlChangeObserver = new MutationObserver((mutations) => {
        if (!mutations.some(isRelevantMutation)) return;

        if (reloadTimer !== undefined) window.clearTimeout(reloadTimer);
        reloadTimer = window.setTimeout(() => {
            reloadTimer = undefined;
            void loadAllComponents();
        }, 0);
    });

    htmlChangeObserver.observe(document.documentElement, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
    });

    return htmlChangeObserver;
};

/** 所有组件的配置列表 */
const getAllConfigs = () => {
    const configs = import.meta.glob<true, string, any>('./config/*.ts', { eager: true });
    const configList: LoaderConfig[] = [];
    Object.keys(configs).forEach((key) => {
        if (configs[key].default) {
            configList.push(configs[key].default);
        }
    });
    return configList;
};

/** 加载组件到目标元素 */
const loadComponent = async (componentConfig: ComponentConfig, targetElement: Element): Promise<void> => {
    if (!targetElement.isConnected || mountedApps.has(targetElement) || pendingElements.has(targetElement)) return;

    pendingElements.add(targetElement);
    try {
        const app = await (async () => {
            if (componentConfig.app instanceof Function) {
                return (await (componentConfig.app as DynamicComponent)()).default;
            }
            return componentConfig.app;
        })();

        if (!targetElement.isConnected || mountedApps.has(targetElement)) return;

        const params = componentConfig.getParams ? await componentConfig.getParams(targetElement) : {};
        if (!targetElement.isConnected || mountedApps.has(targetElement)) return;

        const appInstance = createApp(app, params);
        if (componentConfig.useStore ?? true) setupStore(appInstance);
        if (componentConfig.lazyload ?? true) appInstance.use(VueLazyLoad, LazyOptions);

        /// 执行所有加载前函数
        for (const func of componentConfig.functions ?? []) {
            if (func.timing === 'beforeMount') {
                await func.func(targetElement, appInstance);
            }
        }

        if (!targetElement.isConnected || mountedApps.has(targetElement)) return;

        appInstance.mount(targetElement);
        mountedApps.set(targetElement, appInstance);

        /// 执行所有加载后函数
        for (const func of componentConfig.functions ?? []) {
            if (func.timing === 'afterMount') {
                await func.func(targetElement, appInstance);
            }
        }
    } catch (error) {
        console.error(`Failed to load component on "${componentConfig.selector}"`, error);
    } finally {
        pendingElements.delete(targetElement);
    }
};

/** 根据配置返回Vue加载到的元素对象，如果是需要创建的则进行创建 */
function getTargetElement(component: ComponentConfig) {
    if (
        component.type === 'before' ||
        component.type === 'after' ||
        component.type === 'prepend' ||
        component.type === 'append'
    ) {
        // 重扫时复用已生成的容器，避免重复插入
        const existingElement = document.querySelector(component.selector);
        if (existingElement) return existingElement;

        const targetElement = document.querySelector(component.targetSelector);
        if (targetElement) {
            const selectorConfig = extractSelector(component.selector);
            const containerElement = document.createElement(selectorConfig.element || 'div');
            if (selectorConfig.id !== '') containerElement.id = selectorConfig.id;
            selectorConfig.class.forEach((className) => {
                containerElement.classList.add(className);
            });

            switch (component.type) {
                case 'prepend':
                    targetElement.prepend(containerElement);
                    break;
                case 'append':
                    targetElement.append(containerElement);
                    break;
                case 'before':
                    targetElement.before(containerElement);
                    break;
                case 'after':
                    targetElement.after(containerElement);
                    break;
            }

            return containerElement;
        }
    }
    return document.querySelector(component.selector);
}

/** 所有 loader 目标选择器的并集，用于判断一次 DOM 变化是否值得重扫 */
let cachedCombinedSelector: string | null = null;
const getCombinedSelector = (): string => {
    if (cachedCombinedSelector !== null) return cachedCombinedSelector;

    const selectors = new Set<string>();
    for (const config of getAllConfigs()) {
        for (const component of config.components ?? []) {
            selectors.add(component.selector);
            if ('targetSelector' in component) selectors.add(component.targetSelector);
        }
    }
    cachedCombinedSelector = Array.from(selectors).join(',');
    return cachedCombinedSelector;
};

/** 判断节点是否由已挂载/正在挂载的 Vue 应用管理，避免把 Vue 自身更新当成 HTML 变化 */
const isIgnoredElement = (element: Element): boolean => {
    let current: Element | null = element;
    while (current) {
        if (mountedApps.has(current) || pendingElements.has(current)) return true;
        current = current.parentElement;
    }
    return false;
};

const matchesLoaderSelector = (element: Element): boolean => {
    const selector = getCombinedSelector();
    return selector.length > 0 && element.matches(selector);
};

const isDataLikeAttribute = (name: string | null): boolean =>
    Boolean(name && (name.startsWith('data-') || name === 'class'));

const containsLoaderTarget = (node: Node): boolean => {
    if (node instanceof Element) {
        if (isIgnoredElement(node)) return false;
        if (matchesLoaderSelector(node)) return true;

        const selector = getCombinedSelector();
        if (!selector) return false;
        return Array.from(node.querySelectorAll(selector)).some((element) => !isIgnoredElement(element));
    }

    if (node instanceof Text && node.parentElement) {
        return !isIgnoredElement(node.parentElement) && matchesLoaderSelector(node.parentElement);
    }

    return false;
};

const containsMountedElement = (node: Node): boolean => {
    if (node instanceof Element && mountedApps.has(node)) return true;
    for (const element of mountedApps.keys()) {
        if (node.contains(element)) return true;
    }
    return false;
};

const cleanUpDetachedApps = () => {
    for (const [element, app] of mountedApps) {
        if (!element.isConnected) {
            app.unmount();
            mountedApps.delete(element);
        }
    }
};

const isRelevantMutation = (mutation: MutationRecord): boolean => {
    if (mutation.type === 'attributes' || mutation.type === 'characterData') {
        const target = mutation.target;
        if (target instanceof Element) {
            if (mutation.type === 'attributes' && !isDataLikeAttribute(mutation.attributeName)) return false;
            return !isIgnoredElement(target) && matchesLoaderSelector(target);
        }
        if (target instanceof Text && target.parentElement) {
            return !isIgnoredElement(target.parentElement) && matchesLoaderSelector(target.parentElement);
        }
        return false;
    }

    for (const node of Array.from(mutation.addedNodes)) {
        if (containsLoaderTarget(node)) return true;
    }
    for (const node of Array.from(mutation.removedNodes)) {
        if (containsMountedElement(node)) return true;
    }
    return false;
};

interface Selector {
    id: string;
    class: string[];
    element: string;
}

function extractSelector(selector: string): Selector {
    const idRegex = /#([\w-]+)/;
    const classRegex = /\.([\w-]+)/g;
    const elementRegex = /^[\w-]+/;
    const idMatch = selector.match(idRegex);
    const classMatches = selector.match(classRegex);
    const classes = classMatches ? classMatches.map((match) => match.slice(1)) : [];
    const elementMatch = selector.match(elementRegex);
    return {
        id: idMatch ? idMatch[1] : '',
        class: classes,
        element: elementMatch ? elementMatch[0] : '',
    };
}
