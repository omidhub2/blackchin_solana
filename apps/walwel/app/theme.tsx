'use client';

import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { Monitor, Moon, Sun } from 'lucide-react';

type Theme = 'system' | 'light' | 'dark';
const storageKey = 'walwel:theme';
const validTheme = (value: string | null): Theme => value === 'light' || value === 'dark' ? value : 'system';
const ThemeContext = createContext<{ theme: Theme; setTheme: (theme: Theme) => void }>({ theme: 'system', setTheme: () => {} });

function applyTheme(theme: Theme) {
    const resolved = theme === 'system' ? (window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light') : theme;
    document.documentElement.dataset.theme = resolved;
    document.documentElement.style.colorScheme = resolved;
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', resolved === 'dark' ? '#303238' : '#f3f5f8');
}

export function ThemeProvider({ children }: { children: ReactNode }) {
    const [theme, updateTheme] = useState<Theme>('system');
    const preference = useRef<Theme>('system');
    useEffect(() => {
        try { preference.current = validTheme(localStorage.getItem(storageKey)); } catch { /* Device storage may be blocked. */ }
        updateTheme(preference.current);
        applyTheme(preference.current);
        const media = window.matchMedia('(prefers-color-scheme: dark)');
        const systemChanged = () => { if (preference.current === 'system') applyTheme('system'); };
        const stored = (event: StorageEvent) => {
            if (event.key !== storageKey && event.key !== null) return;
            preference.current = validTheme(event.newValue);
            updateTheme(preference.current);
            applyTheme(preference.current);
        };
        media.addEventListener('change', systemChanged);
        window.addEventListener('storage', stored);
        return () => {
            media.removeEventListener('change', systemChanged);
            window.removeEventListener('storage', stored);
        };
    }, []);

    const setTheme = (value: Theme) => {
        preference.current = value;
        updateTheme(value);
        applyTheme(value);
        try { localStorage.setItem(storageKey, value); } catch { /* Keep the choice for this tab. */ }
    };
    return <ThemeContext.Provider value={{ theme, setTheme }}>{children}</ThemeContext.Provider>;
}

export function ThemePicker({ floating = false }: { floating?: boolean }) {
    const { theme, setTheme } = useContext(ThemeContext);
    const Icon = theme === 'dark' ? Moon : theme === 'light' ? Sun : Monitor;
    return <label className={'theme-picker' + (floating ? ' theme-picker-floating' : '')}>
        <Icon size={17} aria-hidden="true" />
        <span className="sr-only">Color theme</span>
        <select aria-label="Color theme" value={theme} onChange={event => setTheme(validTheme(event.target.value))}>
            <option value="system">System</option>
            <option value="light">Light</option>
            <option value="dark">Dark</option>
        </select>
    </label>;
}
