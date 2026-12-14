import { useEffect, useState } from 'react';
import { NavLink } from 'react-router-dom';
import { SECTIONS } from '../navConfig.js';
import { useAuth } from '../../auth/AuthContext.jsx';
import { useModuleConfig } from '../context/ModuleConfigContext.jsx';
import { fetchHomeOrgEnabled } from '../../utils/homeOrgFlag.js';

export default function FundraisingTabs() {
  const { can } = useAuth();
  const { isItemEnabled } = useModuleConfig();
  const [homeOrgOn, setHomeOrgOn] = useState(false);

  useEffect(() => {
    let cancelled = false;
    fetchHomeOrgEnabled().then((row) => { if (!cancelled) setHomeOrgOn(!!row.enabled); });
    return () => { cancelled = true; };
  }, []);

  const section = SECTIONS.find((item) => item.key === 'fundraising');
  const items = (section?.items || []).filter((item) => (!item.perm || can(item.perm)) && isItemEnabled(item.to));
  if (homeOrgOn && can('partners.read')) {
    items.push({ to: '/admin/fundraising/sponsors', label: 'Sponsors', icon: 'solar:buildings-2-line-duotone' });
  }

  return (
    <div className="mb-3" style={{ overflowX: 'auto' }}>
      <ul className="nav nav-tabs flex-nowrap" style={{ minWidth: 'max-content' }}>
        {items.map((item) => {
          const nested = items.some((other) => other.to !== item.to && other.to.startsWith(`${item.to}/`));
          return (
            <li className="nav-item" key={item.to}>
              <NavLink
                to={item.to}
                end={nested}
                className={({ isActive }) => 'nav-link' + (isActive ? ' active' : '')}
              >
                {item.label}
              </NavLink>
            </li>
          );
        })}
      </ul>
    </div>
  );
}
