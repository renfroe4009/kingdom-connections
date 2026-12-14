export const SPONSOR_PLACEHOLDER = '/assets/sponsors/placeholder.svg';

export function sponsorImageSrc(url) {
  if (!url) return SPONSOR_PLACEHOLDER;
  if (/^https?:\/\//i.test(url)) return url;
  if (url.startsWith('/assets/')) return url;
  if (url.startsWith('/') && !url.startsWith('//')) {
    const origin = (import.meta.env.VITE_API_URL || '').replace(/\/$/, '');
    return `${origin}${url}`;
  }
  return SPONSOR_PLACEHOLDER;
}

export default function SponsorCard({ name, city, description, logoUrl, action }) {
  const src = sponsorImageSrc(logoUrl);
  const placeholder = !logoUrl || src === SPONSOR_PLACEHOLDER;
  return (
    <article className="kc-sponsor-card">
      <img
        className={'kc-sponsor-card__media' + (placeholder ? ' kc-sponsor-card__media--placeholder' : '')}
        src={src}
        alt=""
      />
      <div className="kc-sponsor-card__body">
        <h3 className="kc-sponsor-card__title">{name || 'Sponsor'}</h3>
        {city ? <p className="kc-sponsor-card__city">{city}</p> : null}
        {description ? <p className="kc-sponsor-card__text">{description}</p> : null}
        {action}
      </div>
    </article>
  );
}
