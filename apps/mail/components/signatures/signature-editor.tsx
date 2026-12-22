import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { SIGNATURE_IMAGE, SIGNATURE_LINE } from '@zero/server/signature';
import { Bold, ImageIcon, Italic, LinkIcon, List } from 'lucide-react';
import { EditorContent, useEditor, type Editor } from '@tiptap/react';
import { hairline } from '@/components/settings/settings-ui';
import { compressImage } from '@/lib/image-compression';
import { Image } from '@tiptap/extension-image';
import { Button } from '@/components/ui/button';
import { Link } from '@tiptap/extension-link';
import { Input } from '@/components/ui/input';
import StarterKit from '@tiptap/starter-kit';
import { m } from '@/paraglide/messages';
import { useRef, useState } from 'react';
import { cn } from '@/lib/utils';
import { toast } from 'sonner';

/** An image goes out inside every email, so it is stored small: twice the size it shows at. */
const IMAGE = { quality: 'medium', maxWidth: 480, maxHeight: SIGNATURE_IMAGE.height * 2 } as const;
const MAX_IMAGE_URL = 150_000;

const extensions = [
  StarterKit.configure({
    paragraph: { HTMLAttributes: SIGNATURE_LINE },
    heading: false,
    blockquote: false,
    code: false,
    codeBlock: false,
    horizontalRule: false,
  }),
  Link.configure({ openOnClick: false, HTMLAttributes: { rel: null, target: null } }),
  Image.configure({ inline: true, allowBase64: true, HTMLAttributes: SIGNATURE_IMAGE }),
];

const dataUrl = (file: File) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });

const addImage = async (editor: Editor, file: File) => {
  const src = await compressImage(file, IMAGE)
    .then(dataUrl)
    .catch(() => null);
  if (!src || src.length > MAX_IMAGE_URL)
    toast.error(m['pages.settings.signatures.imageTooLarge']());
  else editor.chain().focus().setImage({ src }).run();
};

/** Writes one signature. Mount it with a `key` per signature: it reads `html` once. */
export function SignatureEditor({
  html,
  onChange,
  label,
  className,
}: {
  html: string;
  onChange: (html: string) => void;
  label: string;
  className?: string;
}) {
  const imageInput = useRef<HTMLInputElement>(null);
  const editor = useEditor({
    extensions,
    content: html,
    shouldRerenderOnTransaction: true,
    onUpdate: ({ editor }) => onChange(editor.isEmpty ? '' : editor.getHTML()),
    editorProps: {
      attributes: {
        'aria-label': label,
        'aria-multiline': 'true',
        role: 'textbox',
        class:
          'min-h-32 px-4 py-3.5 text-sm leading-normal break-words focus:outline-none [&_a]:underline [&_ul]:list-disc [&_ul]:pl-5',
      },
    },
  });
  if (!editor) return null;

  return (
    <div
      className={cn(
        'bg-surface focus-within:ring-primary/60 flex flex-col overflow-hidden rounded-xl border focus-within:ring-1',
        hairline,
        className,
      )}
    >
      <div className={cn('flex items-center gap-0.5 border-b p-1', hairline)}>
        <Tool
          label={m['pages.createEmail.editor.menuBar.bold']()}
          active={editor.isActive('bold')}
          onClick={() => editor.chain().focus().toggleBold().run()}
        >
          <Bold />
        </Tool>
        <Tool
          label={m['pages.createEmail.editor.menuBar.italic']()}
          active={editor.isActive('italic')}
          onClick={() => editor.chain().focus().toggleItalic().run()}
        >
          <Italic />
        </Tool>
        <LinkTool editor={editor} />
        <Tool
          label={m['pages.createEmail.editor.menuBar.bulletList']()}
          active={editor.isActive('bulletList')}
          onClick={() => editor.chain().focus().toggleBulletList().run()}
        >
          <List />
        </Tool>
        <Tool
          label={m['pages.settings.signatures.addImage']()}
          onClick={() => imageInput.current?.click()}
        >
          <ImageIcon />
        </Tool>
        <input
          ref={imageInput}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(event) => {
            const file = event.target.files?.[0];
            // Cleared so the same file can be picked again.
            event.target.value = '';
            if (file) void addImage(editor, file);
          }}
        />
      </div>
      <EditorContent editor={editor} className="flex-1 overflow-y-auto" />
    </div>
  );
}

function Tool({
  label,
  active,
  ...props
}: { label: string; active?: boolean } & React.ComponentProps<typeof Button>) {
  return (
    <Button
      type="button"
      variant="ghost"
      aria-label={label}
      title={label}
      aria-pressed={active}
      className={cn(
        'text-muted-foreground size-11 rounded-lg p-0 md:size-8 [&_svg]:size-4',
        active && 'bg-raised text-foreground',
      )}
      {...props}
    />
  );
}

/** An address as a link: an email address, or a web address with or without its https://. */
const asLink = (address: string) =>
  /^[a-z]+:/i.test(address)
    ? address
    : address.includes('@')
      ? `mailto:${address}`
      : `https://${address}`;

function LinkTool({ editor }: { editor: Editor }) {
  const [open, setOpen] = useState(false);
  const label = m['pages.createEmail.editor.menuBar.link']();
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Tool label={label} active={editor.isActive('link')}>
          <LinkIcon />
        </Tool>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-72 rounded-xl p-2">
        <form
          className="flex gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            // The page around the editor may be a form of its own.
            event.stopPropagation();
            const address = String(new FormData(event.currentTarget).get('address')).trim();
            const chain = editor.chain().focus().extendMarkRange('link');
            if (!address) chain.unsetLink().run();
            else if (editor.state.selection.empty && !editor.isActive('link'))
              chain
                .insertContent({
                  type: 'text',
                  text: address,
                  marks: [{ type: 'link', attrs: { href: asLink(address) } }],
                })
                .run();
            else chain.setLink({ href: asLink(address) }).run();
            setOpen(false);
          }}
        >
          <Input
            name="address"
            aria-label={m['pages.settings.signatures.linkAddress']()}
            placeholder={m['pages.settings.signatures.linkAddress']()}
            defaultValue={editor.getAttributes('link').href ?? ''}
            className="h-9 md:h-8 md:text-[13px]"
          />
          <Button type="submit" className="h-9 rounded-lg px-3 text-[13px] md:h-8">
            {m['common.actions.save']()}
          </Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
