import i18n from 'i18next';
import { initReactI18next } from 'react-i18next';
import LanguageDetector from 'i18next-browser-languagedetector';

// Import translations
import enCommon from './locales/en/common';
import zhCommon from './locales/zh/common';
import enConsole from './locales/en/console';
import zhConsole from './locales/zh/console';
import enReplay from './locales/en/replay';
import zhReplay from './locales/zh/replay';
import enSkill from './locales/en/skill';
import zhSkill from './locales/zh/skill';
import enSetup from './locales/en/setup';
import zhSetup from './locales/zh/setup';
import enAgentBuilder from './locales/en/agentBuilder';
import zhAgentBuilder from './locales/zh/agentBuilder';
import enMapStudio from './locales/en/mapStudio';
import zhMapStudio from './locales/zh/mapStudio';

// Combine translations
const resources = {
    en: {
        translation: {
            ...enCommon,
            console: enConsole,
            replay: enReplay,
            skill: enSkill,
            setup: enSetup,
            agentBuilder: enAgentBuilder,
            mapStudio: enMapStudio,
        }
    },
    zh: {
        translation: {
            ...zhCommon,
            console: zhConsole,
            replay: zhReplay,
            skill: zhSkill,
            setup: zhSetup,
            agentBuilder: zhAgentBuilder,
            mapStudio: zhMapStudio,
        }
    }
};

i18n
    .use(LanguageDetector)
    .use(initReactI18next)
    .init({
        debug: false,
        fallbackLng: 'zh',
        interpolation: {
            escapeValue: false,
        },
        resources
    });

export default i18n;
