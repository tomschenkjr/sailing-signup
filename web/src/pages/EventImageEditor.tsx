import { useState } from 'react';
import { uploadAndAttachImage } from '../lib/images';
import { rpc, supabase } from '../lib/supabase';
import type { EventType } from '../lib/types';
import { Button } from '../ui/controls';
import { ImageUpload, type ImageSelection } from '../ui/ImageUpload';
import { StoredImage } from '../ui/StoredImage';

export function EventImageEditor({ event, busy, act }: {
  event: EventType;
  busy: boolean;
  act: (action: () => Promise<unknown>) => Promise<void>;
}) {
  const [uploading, setUploading] = useState(false);

  const save = ({ file, alt }: ImageSelection) => act(async () => {
    const id = crypto.randomUUID();
    const path = `events/${event.id}/${id}`;
    await uploadAndAttachImage(path, file,
      () => rpc('set_event_type_image', { p_event: event.id, p_image: id, p_alt: alt }),
      async () => {
        const { data, error } = await supabase.from('event_types').select('image_path').eq('id', event.id).maybeSingle();
        if (error) throw error;
        return data?.image_path === path;
      });
    setUploading(false);
  });

  return (
    <div className="stack-s">
      {event.image_path && event.image_alt_text && <StoredImage path={event.image_path} alt={event.image_alt_text} />}
      {uploading ? <ImageUpload busy={busy} onSave={save} onCancel={() => setUploading(false)}
        photoHint="For event headers, use 1600 × 900 px (16:9). JPG, PNG, or WebP. Photos keep their original shape and are resized before upload." /> : (
        <div className="row wrap gap-s">
          <Button variant="secondary" disabled={busy} onClick={() => setUploading(true)}>
            {event.image_path ? 'Replace header photo' : 'Add header photo'}
          </Button>
          {event.image_path && <Button variant="ghost" disabled={busy} onClick={() => {
            if (confirm(`Remove the header photo for ${event.name}?`)) {
              void act(() => rpc('set_event_type_image', { p_event: event.id, p_image: null, p_alt: null }));
            }
          }}>Remove header photo</Button>}
        </div>
      )}
    </div>
  );
}
