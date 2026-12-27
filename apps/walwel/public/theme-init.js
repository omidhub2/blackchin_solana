// Apply only the appearance preference before paint. No account data is stored.
(function () {
    var theme = 'system';
    try { theme = localStorage.getItem('walwel:theme') || 'system'; } catch (_) {}
    var locale = 'en';
    try { locale = localStorage.getItem('walwel:locale') === 'fa' ? 'fa' : 'en'; } catch (_) {}
    document.documentElement.lang = locale;
    document.documentElement.dir = locale === 'fa' ? 'rtl' : 'ltr';
    var dark = theme === 'dark' || (theme !== 'light' && window.matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
    document.documentElement.style.colorScheme = dark ? 'dark' : 'light';
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', dark ? '#303238' : '#f3f5f8');
}());
