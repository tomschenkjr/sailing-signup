import { useState } from 'react';
import { uploadAndAttachImage } from '../lib/images';
import { rpc, supabase } from '../lib/supabase';
import { Button } from '../ui/controls';
import { ImageUpload, type ImageSelection } from '../ui/ImageUpload';
import { StoredImage } from '../ui/StoredImage';

export interface FaqImage {
  id: string;
  question_id: string;
  path: string;
  alt_text: string;
  caption: string | null;
}

export function FaqPhotos({ question, images, editing, busy, act }: {
  question: string;
  images: FaqImage[];
  editing: boolean;
  busy: boolean;
  act: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const [adding, setAdding] = useState(false);
  const save = ({ file, alt, caption }: ImageSelection) => act(async () => {
    const id = crypto.randomUUID();
    await uploadAndAttachImage(`faq/${question}/${id}`, file,
      () => rpc('save_faq_image', { p_id: id, p_question: question, p_alt: alt, p_caption: caption }),
      async () => {
        const { data, error } = await supabase.from('faq_images').select('id').eq('id', id).maybeSingle();
        if (error) throw error;
        return Boolean(data);
      });
    setAdding(false);
  });

  return (
    <>
      {images.map((image, index) => (
        <div key={image.id}>
          <StoredImage path={image.path} alt={image.alt_text} caption={image.caption} />
          {editing && <div className="row wrap gap-s">
            <Button variant="ghost" disabled={busy || index === 0} aria-label={`Move ${image.alt_text} up`}
              onClick={() => act(() => rpc('move_faq_image', { p_id: image.id, p_up: true }))}>Move up</Button>
            <Button variant="ghost" disabled={busy || index === images.length - 1} aria-label={`Move ${image.alt_text} down`}
              onClick={() => act(() => rpc('move_faq_image', { p_id: image.id, p_up: false }))}>Move down</Button>
            <Button variant="destructive" disabled={busy} aria-label={`Remove photo: ${image.alt_text}`}
              onClick={() => {
                if (confirm('Remove this photo from the FAQ?')) void act(() => rpc('delete_faq_image', { p_id: image.id }));
              }}>Remove photo</Button>
          </div>}
        </div>
      ))}
      {editing && (adding
        ? <ImageUpload busy={busy} includeCaption onSave={save} onCancel={() => setAdding(false)} />
        : <Button variant="secondary" disabled={busy} onClick={() => setAdding(true)}>+ Add photo</Button>)}
    </>
  );
}
