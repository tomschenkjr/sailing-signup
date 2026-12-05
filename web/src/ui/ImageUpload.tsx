import { useState } from 'react';
import { imageTypes } from '../lib/images';
import { Button, FormField } from './controls';

export interface ImageSelection {
  file: File;
  alt: string;
  caption: string;
}

export function ImageUpload({ onSave, onCancel, busy, includeCaption = false, photoHint = 'JPG, PNG, or WebP. Photos are resized before upload.' }: {
  onSave: (image: ImageSelection) => void;
  onCancel: () => void;
  busy: boolean;
  includeCaption?: boolean;
  photoHint?: string;
}) {
  const [file, setFile] = useState<File>();
  const [alt, setAlt] = useState('');
  const [caption, setCaption] = useState('');

  return (
    <form className="stack-s image-upload" onSubmit={(event) => {
      event.preventDefault();
      if (file && alt.trim()) onSave({ file, alt: alt.trim(), caption: caption.trim() });
    }}>
      <FormField label="Photo" hint={photoHint}>
        {(field) => <input {...field} type="file" accept={imageTypes} required
          onChange={(event) => setFile(event.target.files?.[0])} />}
      </FormField>
      <FormField label="Alt text" hint="Describe what the photo shows for someone who can’t see it.">
        {(field) => <input {...field} required maxLength={250} value={alt} onChange={(event) => setAlt(event.target.value)} />}
      </FormField>
      {includeCaption && <FormField label="Caption (optional)">
        {(field) => <input {...field} maxLength={500} value={caption} onChange={(event) => setCaption(event.target.value)} />}
      </FormField>}
      <div className="row wrap gap-s">
        <Button type="submit" busy={busy} disabled={!file || !alt.trim()}>Save photo</Button>
        <Button variant="ghost" disabled={busy} onClick={onCancel}>Cancel</Button>
      </div>
    </form>
  );
}
