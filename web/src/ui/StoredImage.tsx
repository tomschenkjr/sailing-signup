import { useEffect, useState } from 'react';
import { imageBucket } from '../lib/images';
import '../styles/images.css';

export function StoredImage({ path, alt, caption }: { path: string; alt: string; caption?: string | null }) {
  const [signed, setSigned] = useState<{ path: string; url: string | null }>();
  useEffect(() => {
    let active = true;
    const refresh = async () => {
      const { data } = await imageBucket.createSignedUrl(path, 3600);
      if (active) setSigned({ path, url: data?.signedUrl ?? null });
    };
    void refresh();
    const timer = window.setInterval(refresh, 50 * 60 * 1000);
    return () => { active = false; window.clearInterval(timer); };
  }, [path]);
  if (signed?.path !== path) return <p className="muted small">Loading photo…</p>;
  if (!signed.url) return <p className="muted small">Photo unavailable.</p>;

  return (
    <figure className="stored-image">
      <a href={signed.url} target="_blank" rel="noopener noreferrer" aria-label={`Open larger photo: ${alt}`}>
        <img src={signed.url} alt={alt} loading="lazy" />
      </a>
      {caption && <figcaption className="muted small">{caption}</figcaption>}
    </figure>
  );
}
