import { useState, useEffect, useRef } from 'react';
import { NavLink, Outlet, useNavigate, Link, useLocation } from 'react-router-dom';
import FundraisingTabs from './FundraisingTabs.jsx';
import { useAuth } from '../../auth/AuthContext.jsx';
import { useTheme } from '../../theme/ThemeContext.jsx';
import BrandMark from './BrandMark.jsx';
import AiAssistant from './AiAssistant.jsx';
import { ToastHost, toast } from '../../components/Toast.jsx';
import { useConfirm } from '../../hooks/useConfirm.jsx';
import { useAdminTheme } from '../../hooks/useAdminTheme.js';
import { IntegrationsProvider } from '../context/IntegrationsContext.jsx';
import { ModuleConfigProvider, useModuleConfig } from '../context/ModuleConfigContext.jsx';
import { SECTIONS, adminItems, visibleNavItems } from '../navConfig.js';
import { fetchHomeOrgEnabled } from '../../utils/homeOrgFlag.js';
import NotificationBell from '../../components/NotificationBell.jsx';

// `children` turns an item into a collapsible group with sub-links beneath it.
// Permissions on children are evaluated independently from the parent.
//
// SECTIONS (navConfig.js) drives the top-level tab bar — shared with the
// Module Manager admin page so the two structures never drift. Each section
// owns its own sidebar item list — clicking a tab swaps which list is shown,
// and the active tab is derived from the current URL (via matchPrefixes)
// rather than tracked as separate state, so browser back/forward and direct
// links stay in sync.

// First navigable path within a section — used both as the tab's own link
// target and as the fallback when a section has no matching prefix.
function firstPath(section) {
  const first = section.items[0];
  return first.children ? first.children[0].to : first.to;
}

// Longest matching prefix wins, so e.g. /reports/seo-settings (Website)
// takes priority over the shorter, generic /reports (Reports).
function matchSection(pathname) {
  let best = null;
  for (const section of SECTIONS) {
    for (const prefix of section.matchPrefixes) {
      if (pathname === prefix || pathname.startsWith(prefix + '/')) {
        if (!best || prefix.length > best.len) best = { key: section.key, len: prefix.length };
      }
    }
  }
  return best?.key || 'crm';
}

function NavGroup({ item, can, isItemEnabled }) {
  const location = useLocation();
  const visibleChildren = (item.children || []).filter((c) => (!c.perm || can(c.perm)) && isItemEnabled(c.to));
  // Auto-expand the group when the user is on one of its sub-pages.
  const isWithinGroup = visibleChildren.some((c) =>
    location.pathname === c.to || location.pathname.startsWith(c.to + '/')
  );
  const [open, setOpen] = useState(isWithinGroup);

  if (visibleChildren.length === 0) return null;

  return (
    <li className={`sidebar-item ${open ? 'selected' : ''}`}>
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className={'sidebar-link primary-hover-bg w-100 d-flex align-items-center' + (isWithinGroup ? ' active' : '')}
        style={{ background: 'transparent', border: 0, justifyContent: 'space-between' }}
      >
        <span className="d-flex align-items-center">
          <span className="aside-icon p-2 rounded-1" style={{ background: 'var(--secondary-subtle)', color: 'var(--secondary)' }}>
            <iconify-icon icon={item.icon} class="fs-6"></iconify-icon>
          </span>
          <span className="hide-menu ps-1">{item.label}</span>
        </span>
        <iconify-icon
          icon={open ? 'solar:alt-arrow-up-line-duotone' : 'solar:alt-arrow-down-line-duotone'}
          class="fs-6 text-muted"
        ></iconify-icon>
      </button>
      {open && (
        <ul className="list-unstyled mb-0 ps-4">
          {visibleChildren.map((c) => (
            <li className="sidebar-item" key={c.to}>
              <NavLink
                end
                to={c.to}
                className={({ isActive }) =>
                  'sidebar-link primary-hover-bg' + (isActive ? ' active' : '')
                }
                    >
                <span className="aside-icon p-2 rounded-1" style={{ background: 'var(--secondary-subtle)', color: 'var(--secondary)' }}>
                  <iconify-icon icon={c.icon} class="fs-6"></iconify-icon>
                </span>
                <span className="hide-menu ps-1 small">{c.label}</span>
              </NavLink>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function AppLayoutInner() {
  useAdminTheme();
  const { user, logout, can, impersonating, stopImpersonating, updateDashboardPreference } = useAuth();
  const { theme, toggleTheme, secondaryColor } = useTheme();
  const { isSectionEnabled, isItemEnabled } = useModuleConfig();
  const navigate = useNavigate();
  const location = useLocation();
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [homeOrgOn, setHomeOrgOn] = useState(false);
  const [dropdownOpen, setDropdownOpen] = useState(false);
  const [aiOpen, setAiOpen] = useState(false);
  const dropdownRef = useRef(null);
  const moduleScrollRef = useRef(null);
  const [moduleScroll, setModuleScroll] = useState({ canLeft: false, canRight: false });
  const { confirm, dialog: confirmDialog } = useConfirm();

  useEffect(() => {
    let cancelled = false;
    fetchHomeOrgEnabled().then((row) => { if (!cancelled) setHomeOrgOn(!!row.enabled); });
    return () => { cancelled = true; };
  }, []);

  const visibleSections = SECTIONS.filter((s) => isSectionEnabled(s.key));
  const activeSectionKey = matchSection(location.pathname);
  const activeSection = visibleSections.find((s) => s.key === activeSectionKey) || visibleSections[0] || SECTIONS[0];

  useEffect(() => {
    function handleClickOutside(e) {
      if (dropdownRef.current && !dropdownRef.current.contains(e.target)) {
        setDropdownOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  // Top-bar module switcher scrolls horizontally rather than wrapping (so it
  // stays on the same row as AI Assistant/theme/user no matter how many
  // modules exist), but a bare overflow-x:auto with a hidden scrollbar gives
  // a mouse user no way to tell more tabs exist off-screen or reach them —
  // so it doubles as a real slider with arrow buttons that only render when
  // there's actually something to scroll to.
  function updateModuleScroll() {
    const el = moduleScrollRef.current;
    if (!el) return;
    setModuleScroll({
      canLeft: el.scrollLeft > 4,
      canRight: el.scrollLeft + el.clientWidth < el.scrollWidth - 4,
    });
  }
  useEffect(() => {
    updateModuleScroll();
    const el = moduleScrollRef.current;
    if (!el) return undefined;
    const onScroll = () => updateModuleScroll();
    const onResize = () => updateModuleScroll();
    el.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('resize', onResize);
    return () => {
      el.removeEventListener('scroll', onScroll);
      window.removeEventListener('resize', onResize);
    };
  }, [activeSectionKey]);
  function scrollModules(dir) {
    moduleScrollRef.current?.scrollBy({ left: dir * 220, behavior: 'smooth' });
  }

  function closeSidebar() { setSidebarOpen(false); }

  async function doLogout() {
    if (!(await confirm('Sign out?', { danger: false, confirmLabel: 'Sign Out' }))) return;
    await logout();
    navigate('/login', { replace: true });
  }

  const initials = `${user?.first_name?.[0] || ''}${user?.last_name?.[0] || ''}` || user?.email?.[0]?.toUpperCase() || '?';

  return (
    <div id="main-wrapper" className={sidebarOpen ? 'sidebar-open' : ''}>
      {/* Impersonation banner */}
      {impersonating && (
        <div style={{
          position: 'fixed', top: 0, left: 0, right: 0, zIndex: 9999,
          background: '#e67e22', color: '#fff',
          padding: '8px 16px',
          display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 12,
          fontSize: 14, fontWeight: 600,
        }}>
          <iconify-icon icon="solar:eye-line-duotone" style={{ fontSize: 18 }}></iconify-icon>
          Viewing as {impersonating.first_name} {impersonating.last_name} ({impersonating.email})
          <button
            onClick={stopImpersonating}
            style={{ background: 'rgba(255,255,255,0.25)', border: 'none', color: '#fff', borderRadius: 6, padding: '6px 14px', cursor: 'pointer', fontWeight: 600 }}
          >
            Stop impersonating
          </button>
        </div>
      )}

      {/* Mobile backdrop */}
      <div className="sidebar-backdrop" onClick={closeSidebar} />

      <aside className="left-sidebar with-vertical">
        <div className="brand-logo d-flex align-items-center justify-content-center w-100" style={{ padding: 10 }}>
          <BrandMark size="sm" linkHome homeTo="/admin/dashboard" />
        </div>

        {/* Module / section switcher — mobile only. Desktop keeps its version in the
            topbar; on mobile everything lives in this one drawer instead. */}
        <div
          className="d-lg-none d-flex gap-2 px-3 pb-3 module-switcher-scroll"
          style={{ overflowX: 'auto', flexWrap: 'nowrap', WebkitOverflowScrolling: 'touch' }}
        >
          {visibleSections.map((s) => {
            const active = s.key === activeSectionKey;
            return (
              <button
                key={s.key}
                type="button"
                onClick={() => navigate(firstPath(s))}
                className="btn btn-sm d-flex align-items-center gap-2 flex-shrink-0"
                style={{
                  borderRadius: 20,
                  padding: '6px 14px',
                  fontWeight: 600,
                  whiteSpace: 'nowrap',
                  border: active ? 'none' : '1px solid var(--border-warm)',
                  background: active ? 'var(--bs-dark, #111)' : 'transparent',
                  color: active ? '#fff' : 'inherit',
                }}
                    >
                <iconify-icon icon={s.icon} class="fs-6"></iconify-icon>
                {s.label}
              </button>
            );
          })}
          {/* Opens the public website in a new tab; sits right after Reports. */}
          <a
            href="/"
            target="_blank"
            rel="noopener noreferrer"
            className="btn btn-sm d-flex align-items-center gap-2 flex-shrink-0"
            style={{ borderRadius: 20, padding: '6px 14px', fontWeight: 600, whiteSpace: 'nowrap', border: '1px solid var(--border-warm)', background: 'transparent', color: 'inherit' }}
            title="Open the public website in a new tab"
            data-testid="view-website"
          >
            <iconify-icon icon="solar:global-line-duotone" class="fs-6"></iconify-icon>
            View Website
            <iconify-icon icon="solar:arrow-right-up-line-duotone" class="fs-6"></iconify-icon>
          </a>
        </div>

        <div className="scroll-sidebar">
          <nav className="sidebar-nav">
            <ul id="sidebarnav" className="mb-0" onClick={closeSidebar}>
              <li className="nav-small-cap">
                <i className="ti ti-dots nav-small-cap-icon fs-4"></i>
                <span className="hide-menu">{activeSection.label}</span>
              </li>
              {visibleNavItems(activeSection.items, { can, isItemEnabled, homeOrgOn }).map((n) => (
                n.children
                  ? <NavGroup key={n.to} item={n} can={can} isItemEnabled={isItemEnabled} />
                  : (
                    <li className="sidebar-item" key={n.to}>
                      <NavLink
                        end
                        to={n.to}
                        className={({ isActive }) =>
                          'sidebar-link primary-hover-bg' + (isActive ? ' active' : '')
                        }
                      >
                        <span className="aside-icon p-2 rounded-1" style={{ background: 'var(--secondary-subtle)', color: 'var(--secondary)' }}>
                          <iconify-icon icon={n.icon} class="fs-6"></iconify-icon>
                        </span>
                        <span className="hide-menu ps-1">{n.label}</span>
                      </NavLink>
                    </li>
                  )
              ))}

            </ul>
          </nav>
        </div>

        <div className="fixed-profile mx-3 mt-3">
          <div className="card mb-0 shadow-none" style={{ background: secondaryColor }}>
            <div className="card-body p-2">
              <div className="d-flex align-items-center gap-2" style={{ minWidth: 0 }}>
                <div className="avatar-initials flex-shrink-0" style={{ background: 'var(--brand)', color: 'white' }}>{initials}</div>
                <div style={{ minWidth: 0, flex: 1 }}>
                  <div className="text-white fw-semibold text-truncate" style={{ fontSize: '0.85rem' }}>{user?.first_name} {user?.last_name}</div>
                  <div className="text-truncate" style={{ fontSize: '0.75rem', color: 'rgba(255,255,255,0.65)' }}>{user?.email}</div>
                  <div className="hide-menu" style={{ fontSize: '0.72rem', color: 'rgba(255,255,255,0.35)' }}>v{__APP_VERSION__}</div>
                </div>
                <button onClick={doLogout} className="btn btn-sm btn-link text-white p-0 flex-shrink-0" title="Sign out" aria-label="Sign out">
                  <iconify-icon icon="solar:logout-3-line-duotone" class="fs-5"></iconify-icon>
                </button>
              </div>
            </div>
          </div>
        </div>
      </aside>

      <div className="page-wrapper" style={impersonating ? { paddingTop: 40 } : undefined}>
        <div className="body-wrapper">
          <div className="container-fluid mw-100">
            <header className="topbar sticky-top" style={{ borderBottom: '1px solid var(--border-warm)' }}>
              {/* flexWrap: 'nowrap' is required here — Bootstrap's .d-flex on <nav>
                  allows wrapping by default, and once the hamburger/brand became
                  visible up to 1300px (below) alongside the module switcher (visible
                  from 992px), there wasn't always room for both plus AI Assistant/
                  theme/user on one line, so the whole bar wrapped to a second row
                  at common laptop/tablet widths (e.g. 1024px). The module switcher
                  is the one flexible child (flex-grow-1 + minWidth:0 + its own
                  horizontal scroll/slider below) — everything else here must stay
                  flex-shrink:0 so 100% of any squeeze lands on the scrollable tab
                  strip instead of the bar wrapping or those controls compressing. */}
              <nav className="navbar p-2 d-flex align-items-center gap-3" style={{ flexWrap: 'nowrap' }}>
                {/* Left: hamburger + brand. Visible throughout the whole "sidebar is a
                    slide-out drawer" range (<1300px, see .d-1300-none / the vendor
                    theme's own sidebar breakpoint in styles.css) — not just below
                    Bootstrap's lg (992px), so there's no dead zone on laptop widths
                    where the sidebar is hidden but nothing can open it. */}
                <ul className="navbar-nav d-flex flex-row align-items-center gap-2 mb-0" style={{ flexShrink: 0 }}>
                  <li className="nav-item d-1300-none">
                    <button
                      className="btn btn-light btn-sm border d-flex align-items-center justify-content-center"
                      style={{ width: 44, height: 44 }}
                      onClick={() => setSidebarOpen((v) => !v)}
                      aria-label="Toggle menu"
                    >
                      <iconify-icon icon="solar:hamburger-menu-line-duotone" class="fs-5"></iconify-icon>
                    </button>
                  </li>
                  <li className="nav-item d-1300-none">
                    <BrandMark size="sm" linkHome homeTo="/admin/dashboard" />
                  </li>
                </ul>

                {/* Center: module / section switcher — desktop only. On mobile this
                    wrapped across 2-3 rows and ate most of the visible screen before
                    any page content; it moves into the sidebar drawer instead (below).
                    Scrolls horizontally rather than wrapping so adding more modules
                    later (Membership, Volunteer, Golf, ...) never breaks the layout —
                    `minWidth: 0` is required on this flex child so it can actually
                    shrink below its content width and hand overflow to the scrollbar
                    instead of pushing the right-side controls off-screen. Doubles as
                    a real slider: arrow buttons (only rendered when there's actually
                    more to scroll to) give a mouse user a visible, clickable way to
                    reach off-screen tabs instead of relying on an invisible-scrollbar
                    swipe/shift-wheel gesture. */}
                <div className="d-none d-lg-flex align-items-center gap-1 flex-grow-1" style={{ minWidth: 0 }}>
                  {moduleScroll.canLeft && (
                    <button
                      type="button"
                      onClick={() => scrollModules(-1)}
                      className="btn btn-light btn-sm border d-flex align-items-center justify-content-center flex-shrink-0"
                      style={{ width: 30, height: 30, borderRadius: '50%', padding: 0 }}
                      aria-label="Scroll modules left"
                    >
                      <iconify-icon icon="solar:alt-arrow-left-line-duotone" class="fs-6"></iconify-icon>
                    </button>
                  )}
                  <div
                    ref={moduleScrollRef}
                    className="d-flex align-items-center gap-2 module-switcher-scroll"
                    style={{ overflowX: 'auto', flexWrap: 'nowrap', minWidth: 0, WebkitOverflowScrolling: 'touch' }}
                  >
                    {visibleSections.map((s) => {
                      const active = s.key === activeSectionKey;
                      return (
                        <button
                          key={s.key}
                          type="button"
                          // Below 1300px the sidebar is a slide-out drawer, not pinned
                          // (see styles.css), so there's nowhere else to see this
                          // module's sub-items after navigating — open the drawer too.
                          // No-op above 1300px: the drawer CSS doesn't apply there.
                          onClick={() => { navigate(firstPath(s)); setSidebarOpen(true); }}
                          className="btn btn-sm d-flex align-items-center gap-2 flex-shrink-0"
                          style={{
                            borderRadius: 20,
                            padding: '6px 16px',
                            fontWeight: 600,
                            whiteSpace: 'nowrap',
                            border: active ? 'none' : '1px solid var(--border-warm)',
                            background: active ? 'var(--bs-dark, #111)' : 'transparent',
                            color: active ? '#fff' : 'inherit',
                          }}
                        >
                          <iconify-icon icon={s.icon} class="fs-6"></iconify-icon>
                          {s.label}
                        </button>
                      );
                    })}
                    {/* Opens the public website in a new tab; sits right after Reports. */}
                    <a
                      href="/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="btn btn-sm d-flex align-items-center gap-2 flex-shrink-0"
                      style={{ borderRadius: 20, padding: '6px 16px', fontWeight: 600, whiteSpace: 'nowrap', border: '1px solid var(--border-warm)', background: 'transparent', color: 'inherit' }}
                      title="Open the public website in a new tab"
                      data-testid="view-website"
                    >
                      <iconify-icon icon="solar:global-line-duotone" class="fs-6"></iconify-icon>
                      View Website
                      <iconify-icon icon="solar:arrow-right-up-line-duotone" class="fs-6"></iconify-icon>
                    </a>
                  </div>
                  {moduleScroll.canRight && (
                    <button
                      type="button"
                      onClick={() => scrollModules(1)}
                      className="btn btn-light btn-sm border d-flex align-items-center justify-content-center flex-shrink-0"
                      style={{ width: 30, height: 30, borderRadius: '50%', padding: 0 }}
                      aria-label="Scroll modules right"
                    >
                      <iconify-icon icon="solar:alt-arrow-right-line-duotone" class="fs-6"></iconify-icon>
                    </button>
                  )}
                </div>

                {/* Right: always-visible controls */}
                <ul className="navbar-nav flex-row align-items-center gap-2 ms-auto mb-0" style={{ flexShrink: 0 }}>
                  <li className="nav-item">
                    <button
                      className="btn btn-primary btn-sm d-flex align-items-center gap-1 px-3"
                      style={{ height: 44, borderRadius: 22 }}
                      onClick={() => setAiOpen((v) => !v)}
                      title="AI Assistant"
                    >
                      <iconify-icon icon="solar:stars-line-duotone" class="fs-5"></iconify-icon>
                      <span className="d-none d-sm-inline fw-semibold" style={{ fontSize: '0.82rem' }}>AI Assistant</span>
                    </button>
                  </li>
                  <li className="nav-item">
                    <button
                      className="btn btn-light btn-sm border d-flex align-items-center justify-content-center"
                      style={{ width: 44, height: 44 }}
                      onClick={toggleTheme}
                      title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}
                    >
                      <iconify-icon
                        icon={theme === 'dark'
                          ? 'solar:sun-line-duotone'
                          : 'solar:moon-sleep-line-duotone'}
                        class="fs-5"
                      ></iconify-icon>
                    </button>
                  </li>
                  {can('partners.read') && (
                    <li className="nav-item">
                      <NotificationBell apiBase="/partners/notifications" />
                    </li>
                  )}
                  <li className="nav-item" style={{ position: 'relative' }} ref={dropdownRef}>
                      <button
                        type="button"
                        className="btn btn-light d-flex align-items-center gap-2 border"
                        onClick={() => setDropdownOpen((v) => !v)}
                        aria-expanded={dropdownOpen}
                      >
                        <div className="avatar-initials" style={{ background: 'var(--brand)', color: 'white', width: 32, height: 32 }}>
                          {initials}
                        </div>
                        <span className="d-none d-md-inline fw-semibold text-dark">
                          {user?.first_name || user?.email}
                        </span>
                        <iconify-icon icon="solar:alt-arrow-down-line-duotone" class="fs-6 text-muted"></iconify-icon>
                      </button>
                      {dropdownOpen && (
                        <ul className="dropdown-menu dropdown-menu-end shadow show" style={{ minWidth: 240, position: 'absolute', right: 0, top: '100%', zIndex: 1050 }}>
                          <li className="px-3 py-2 border-bottom">
                            <div className="fw-bold text-dark">{user?.first_name} {user?.last_name}</div>
                            <small className="text-muted">{user?.email}</small>
                            {user?.roles?.length ? (
                              <div className="mt-1">
                                {user.roles.map((r) => (
                                  <span key={r} className="badge bg-primary-subtle text-primary me-1">{r}</span>
                                ))}
                              </div>
                            ) : null}
                          </li>
                          <li>
                            <Link
                              className="dropdown-item d-flex align-items-center gap-2"
                              to="/admin/account"
                              onClick={() => setDropdownOpen(false)}
                            >
                              <iconify-icon icon="solar:shield-keyhole-line-duotone"></iconify-icon>
                              <span>My Account &amp; Security</span>
                            </Link>
                          </li>
                          {adminItems.filter((a) => can(a.perm)).length > 0 && (
                            <>
                              <li>
                                <h6 className="dropdown-header text-uppercase small text-muted px-3 pt-2 pb-1 mb-0">
                                  Settings
                                </h6>
                              </li>
                              {adminItems.filter((a) => can(a.perm)).map((n) => (
                                <li key={n.to}>
                                  <Link
                                    className="dropdown-item d-flex align-items-center gap-2"
                                    to={n.to}
                                    onClick={() => setDropdownOpen(false)}
                                  >
                                    <iconify-icon icon={n.icon}></iconify-icon>
                                    <span>{n.label}</span>
                                  </Link>
                                </li>
                              ))}
                            </>
                          )}
                          <li>
                            <h6 className="dropdown-header text-uppercase small text-muted px-3 pt-2 pb-1 mb-0">
                              Dashboard View
                            </h6>
                          </li>
                          <li>
                            <button
                              type="button"
                              className="dropdown-item d-flex align-items-center gap-2"
                              onClick={async () => {
                                setDropdownOpen(false);
                                if (user?.default_dashboard === 'sales') {
                                  try { await updateDashboardPreference('nonprofit'); }
                                  catch (_e) { toast('Could not update dashboard preference', 'error'); }
                                }
                              }}
                            >
                              <iconify-icon icon="solar:heart-line-duotone"></iconify-icon>
                              <span>Nonprofit</span>
                              {user?.default_dashboard !== 'sales' && (
                                <iconify-icon icon="solar:check-circle-bold" class="ms-auto text-success"></iconify-icon>
                              )}
                            </button>
                          </li>
                          <li>
                            <button
                              type="button"
                              className="dropdown-item d-flex align-items-center gap-2"
                              onClick={async () => {
                                setDropdownOpen(false);
                                if (user?.default_dashboard !== 'sales') {
                                  try { await updateDashboardPreference('sales'); }
                                  catch (_e) { toast('Could not update dashboard preference', 'error'); }
                                }
                              }}
                            >
                              <iconify-icon icon="solar:chart-2-line-duotone"></iconify-icon>
                              <span>Sales</span>
                              {user?.default_dashboard === 'sales' && (
                                <iconify-icon icon="solar:check-circle-bold" class="ms-auto text-success"></iconify-icon>
                              )}
                            </button>
                          </li>
                          <li><hr className="dropdown-divider" /></li>
                          <li>
                            <button
                              type="button"
                              className="dropdown-item d-flex align-items-center gap-2 text-danger"
                              onClick={doLogout}
                            >
                              <iconify-icon icon="solar:logout-3-line-duotone"></iconify-icon>
                              <span>Sign out</span>
                            </button>
                          </li>
                        </ul>
                      )}
                    </li>
                  </ul>
              </nav>
            </header>

            <main style={{ padding: '24px 8px' }}>
              {activeSectionKey === 'fundraising' && <FundraisingTabs />}
              <Outlet />
            </main>
          </div>
        </div>
      </div>

      <AiAssistant open={aiOpen} onClose={() => setAiOpen(false)} />
      <ToastHost />
      {confirmDialog}
    </div>
  );
}

export default function AppLayout() {
  return (
    <ModuleConfigProvider>
      <IntegrationsProvider>
        <AppLayoutInner />
      </IntegrationsProvider>
    </ModuleConfigProvider>
  );
}
