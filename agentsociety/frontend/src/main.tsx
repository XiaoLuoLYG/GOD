import { lazy, Suspense, useEffect, type ReactElement } from 'react'
import ReactDOM from 'react-dom/client'
import './index.css'
import './i18n'
import { Navigate, RouterProvider, createBrowserRouter, useLocation } from 'react-router-dom'
import { ConfigProvider, Spin, ThemeConfig } from 'antd'
import enUS from 'antd/locale/en_US'
import zhCN from 'antd/locale/zh_CN'
import { useTranslation } from 'react-i18next'

const SetupPage = lazy(() => import('./pages/Setup'))
const PixelReplay = lazy(() => import('./pages/PixelReplay'))
const AgentBuilder = lazy(() => import('./pages/AgentBuilder'))
const SkillsPage = lazy(() => import('./pages/Skills'))
const MapStudioPage = lazy(() => import('./pages/MapStudio'))

// Under code-server path proxy (e.g. /proxy/5174/), keep router + asset base aligned.
const routerBasename = (() => {
    const base = (import.meta.env.BASE_URL || '/').replace(/\/$/, '')
    return base === '' ? undefined : base
})()

function Page({ titleKey, children }: { titleKey: string, children: ReactElement }) {
    const { t } = useTranslation()
    useEffect(() => {
        document.title = t(titleKey)
    }, [t, titleKey])
    return children
}

function Home() {
    const { search } = useLocation()
    const workspace = new URLSearchParams(search).get('workspace_path') ?? import.meta.env.VITE_REPLAY_WORKSPACE_PATH
    return workspace ? <PixelReplay /> : <Navigate replace to={{ pathname: '/setup', search }} />
}

const router = createBrowserRouter([
    {
        path: "/",
        element: <Page titleKey="replay.pixel.overview.title"><Home /></Page>,
    },
    {
        path: "/pixel-replay",
        element: <Page titleKey="replay.pixel.overview.title"><PixelReplay /></Page>,
    },
    {
        path: "/pixel-replay/:hypothesisId/:experimentId",
        element: <Page titleKey="replay.pixel.overview.title"><PixelReplay /></Page>,
    },
    {
        path: "/agent-builder",
        element: <Page titleKey="agentBuilder.title"><AgentBuilder /></Page>,
    },
    {
        path: "/setup",
        element: <Page titleKey="setup.header.title"><SetupPage /></Page>,
    },
    {
        path: "/map-studio",
        element: <Page titleKey="mapStudio.header.title"><MapStudioPage /></Page>,
    },
    {
        path: "/skills",
        element: <Page titleKey="skill.title"><SkillsPage /></Page>,
    },
    {
        path: "*",
        element: <Navigate to="/" />,
    }
], { basename: routerBasename })

const theme: ThemeConfig = {
    token: {
        colorPrimary: "#146878",
        colorPrimaryHover: "#197483",
        colorLink: "#146878",
        colorLinkHover: "#197483",
        colorInfo: "#146878",
        colorSuccess: "#56a66f",
        colorWarning: "#e8a33f",
        colorError: "#b43748",
        colorTextPlaceholder: "#596b72",
        borderRadius: 8,
        colorText: "#26343a",
        colorTextSecondary: "#516870",
        colorTextTertiary: "#596b72",
        colorBgContainer: "#fffdf8",
        colorBgLayout: "#f1f8f7",
        colorBorder: "#d4e7e5",
        fontFamily: '"Avenir Next", "Geist", "SF Pro Text", "PingFang SC", "Microsoft YaHei", sans-serif',
    },
    components: {
        Layout: {
            lightSiderBg: "#eef8f6",
            headerBg: "#fffdf8",
        },
        Button: {
            algorithm: true,
            colorLinkHover: "#197483",
            colorBgContainer: "#fffdf8",
            controlHeight: 36,
        },
        Select: {
            colorBgContainer: "#fffdf8",
        },
        Card: {
            colorBgContainer: "#fffdf8",
        },
        Table: {
            headerBg: "#eaf7f5",
            // Pinned cells must hide the columns scrolling underneath them.
            rowHoverBg: "#f2f7f3",
        }
    }
};

const App = () => {
    const { i18n } = useTranslation();
    const english = i18n.resolvedLanguage === 'en';
    const antdLocale = english ? enUS : zhCN;

    useEffect(() => {
        document.documentElement.lang = english ? 'en' : 'zh-CN';
    }, [english]);

    return (
        <ConfigProvider theme={theme} locale={antdLocale}>
            <Suspense fallback={<Spin fullscreen />}>
                <RouterProvider router={router} />
            </Suspense>
        </ConfigProvider>
    );
}

ReactDOM.createRoot(document.getElementById('root')!).render(
    <App />
)
