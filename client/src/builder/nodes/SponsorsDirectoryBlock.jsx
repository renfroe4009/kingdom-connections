// Public Sponsors directory. Cards come from active Kingdom Partners that
// an admin marked public. The block is placed from the page builder.
// Home Org off: nothing on the live page, a short note in the editor.

import { useEffect, useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { useNode } from '@craftjs/core';
import api from '../../api/client.js';
import { FieldGroup, NumberField, TextField, TextareaField } from '../fields/index.jsx';
import { IDENTITY_DEFAULTS, cssVars, cx, useDomIdentity, useIsEditing, useNodeRef } from './nodeUtils.js';
import { sponsorImageSrc } from '../../components/SponsorCard.jsx';
import { sponsorSlugFromSignupPath, useSponsorFollows, SponsorFollowButton } from '../../components/SponsorFollows.jsx';
import { useAuth } from '../../auth/AuthContext.jsx';

export default function SponsorsDirectoryBlock({
  heading, intro, searchPlaceholder, buttonLabel, emptyText, columns,
}) {
  const ref = useNodeRef();
  const editing = useIsEditing();
  const { user, impersonating } = useAuth();
  const isPortal = !!user?.roles?.includes('portal');
  const viewAs = !!impersonating?.portal_view_as;
  const { domId, customClass } = useDomIdentity('sponsors');
  const [rows, setRows] = useState([]);
  const [enabled, setEnabled] = useState(false);
  const [loading, setLoading] = useState(true);
  const [query, setQuery] = useState('');
  const follows = useSponsorFollows({ active: enabled && isPortal && !editing && !viewAs });

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    api.get('/partners/public/directory')
      .then(({ data }) => {
        if (cancelled) return;
        setEnabled(!!data?.enabled);
        setRows(Array.isArray(data?.rows) ? data.rows : []);
      })
      .catch(() => { if (!cancelled) { setEnabled(false); setRows([]); } })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return rows;
    return rows.filter((row) => (
      (row.name || '').toLowerCase().includes(q)
      || (row.city || '').toLowerCase().includes(q)
      || (row.description || '').toLowerCase().includes(q)
    ));
  }, [rows, query]);

  if (loading) {
    return (
      <div ref={ref} id={domId} className={cx('bx-sponsors', customClass)}>
        {editing && <div className="bx-editor-note">Loading sponsors…</div>}
      </div>
    );
  }

  if (!enabled && !editing) {
    return <div ref={ref} id={domId} className={customClass} hidden />;
  }

  return (
    <div ref={ref} id={domId} className={cx('bx-sponsors', customClass)}>
      {heading && <h2 className="bx-heading">{heading}</h2>}
      {intro && <p className="bx-text">{intro}</p>}
      {!enabled && editing && (
        <div className="bx-editor-note">Sponsors directory is hidden on the live page until Home Org is turned on.</div>
      )}
      {enabled && (
        <>
          <div className="form-field bx-sponsors__search">
            <label htmlFor={`${domId}-search`}>Search sponsors</label>
            <input
              id={`${domId}-search`}
              value={query}
              placeholder={searchPlaceholder}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {!visible.length && (
            <div className="bx-editor-note">{query.trim() ? 'No sponsors match that search.' : emptyText}</div>
          )}
          <div className="bx-card-grid" style={cssVars({ '--bx-cards': Number(columns) || 3 })}>
            {visible.map((row) => {
              const logo = sponsorImageSrc(row.logo_url);
              const join = (
                editing
                  ? <span className="bx-btn bx-sponsors__join">{buttonLabel}</span>
                  : <Link className="bx-btn bx-sponsors__join" to={row.signup_path}>{buttonLabel}</Link>
              );
              const slug = sponsorSlugFromSignupPath(row.signup_path);
              return (
                <article key={row.signup_path} className="bx-card kc-sponsor-card">
                  <div className="kc-sponsor-card__media">
                    <img src={logo} alt="" />
                  </div>
                  <div className="bx-card__body">
                    <h3 className="bx-card__title">{row.name}</h3>
                    {row.city && <p className="bx-card__eyebrow">{row.city}</p>}
                    {row.description && <p className="bx-card__text bx-sponsors__text">{row.description}</p>}
                    <div className="bx-sponsors__actions">
                      {join}
                      {!editing && enabled && (
                        <SponsorFollowButton slug={slug} follows={follows} className="bx-btn bx-btn--outline" />
                      )}
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}

function SponsorsDirectorySettings() {
  const { props, actions: { setProp } } = useNode((node) => ({ props: node.data.props }));
  const p = (key) => (value) => setProp((s) => { s[key] = value; });
  return (
    <>
      <FieldGroup title="Sponsors">
        <TextField label="Heading" value={props.heading} onChange={p('heading')} />
        <TextareaField label="Intro" value={props.intro} onChange={p('intro')} rows={3} />
        <TextField label="Search placeholder" value={props.searchPlaceholder} onChange={p('searchPlaceholder')} />
        <TextField label="Button label" value={props.buttonLabel} onChange={p('buttonLabel')} />
        <TextField label="Empty message" value={props.emptyText} onChange={p('emptyText')} />
        <NumberField label="Columns" value={props.columns} onChange={p('columns')} min={1} max={4} />
      </FieldGroup>
      <FieldGroup title="Identity" defaultOpen={false}>
        <TextField label="Custom ID" value={props.customId} onChange={p('customId')} />
        <TextField label="Custom CSS class" value={props.customClass} onChange={p('customClass')} />
      </FieldGroup>
      <p className="bxf__hint" style={{ padding: '0 4px 8px' }}>
        Cards are active Kingdom Partners marked public on the organization page. This block is hidden on the live site when Home Org is off.
      </p>
    </>
  );
}

SponsorsDirectoryBlock.craft = {
  displayName: 'Sponsors',
  props: {
    ...IDENTITY_DEFAULTS,
    heading: 'Our Sponsors',
    intro: 'Kingdom Partner organizations. Join with a sponsor to make them your Home Org.',
    searchPlaceholder: 'Search by name or city',
    buttonLabel: 'Join with this sponsor',
    emptyText: 'No sponsors are listed right now.',
    columns: 3,
  },
  related: { settings: SponsorsDirectorySettings },
};
