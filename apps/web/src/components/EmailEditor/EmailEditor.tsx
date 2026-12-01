/* eslint-disable @typescript-eslint/no-explicit-any */
import {EditorContent, useEditor} from '@tiptap/react';
import StarterKit from '@tiptap/starter-kit';
import {TextAlign} from '@tiptap/extension-text-align';
import {Color} from '@tiptap/extension-color';
import {TextStyle} from '@tiptap/extension-text-style';
import {Link} from '@tiptap/extension-link';
import Placeholder from '@tiptap/extension-placeholder';
import {Variable} from './VariableExtension';
import {setAvailableVariables, VariableMention} from './VariableMention';
import {LogicMention} from './LogicMention';
import {subscribeSuggestionOpen} from './suggestionPopup';
import {Toolbar} from './Toolbar';
import {ResizableImage} from './ResizableImage';
import {HtmlEditor} from './HtmlEditor';
import {useContactFields, useContacts, useSegmentContacts} from '../../lib/hooks/useContacts';
import {useConfig} from '../../lib/hooks/useConfig';
import {useTemplateFieldWarnings, useTemplateValidation} from '../../lib/hooks/useTemplateValidation';
import {useEffect, useRef, useState} from 'react';
import {renderTemplate} from '@plunk/shared';
import {
  Button,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@plunk/ui';
import {AlertTriangle, Code2, Eye, Monitor, Smartphone, Tablet, Upload, X} from 'lucide-react';
import {network} from '../../lib/network';
import {detectCustomHtmlPatterns, wrapEmailWithStyles} from '../../lib/emailStyles';
import 'tippy.js/dist/tippy.css';

interface EmailEditorProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  // Optional props for preview header
  subject?: string;
  from?: string;
  replyTo?: string;
  // When set, the "Preview as" dropdown is scoped to this segment's members
  // instead of all contacts in the project (used for SEGMENT-audience campaigns)
  segmentId?: string;
}

interface ShopifyCatalogProduct {
  id: string;
  title: string;
  handle: string;
  productType: string;
  category: string;
  categoryPath: string;
  imageUrl: string | null;
  imageAlt: string;
  url: string;
  available: boolean;
  priceMin: string | null;
  priceMax: string | null;
}

const SHOPIFY_CATALOG_ENDPOINT = 'https://rfm-crm-prototype-production.up.railway.app/api/email/shopify/catalog';

function escapeEmailHtml(value: string): string {
  return value.replace(/[&<>"']/g, char => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[char] || char));
}

function formatCatalogPrice(value: string | null): string {
  if (!value || !Number.isFinite(Number(value))) return '';
  return new Intl.NumberFormat('pt-BR', {style: 'currency', currency: 'BRL'}).format(Number(value));
}

const commonVariables = [
  {name: 'id', description: 'ID do contato'},
  {name: 'email', description: 'E-mail do destinatário'},
  {name: 'unsubscribeUrl', description: 'Link de descadastro'},
  {name: 'subscribeUrl', description: 'Link de inscrição'},
  {name: 'manageUrl', description: 'Link para gerenciar preferências'},
];

export function EmailEditor({value, onChange, placeholder, subject, from, replyTo, segmentId}: EmailEditorProps) {
  // Detect if initial value has custom HTML and start in appropriate mode
  const initialMode = detectCustomHtmlPatterns(value) ? 'html' : 'visual';

  const [mode, setMode] = useState<'visual' | 'html'>(initialMode);
  const [htmlContent, setHtmlContent] = useState(value);
  const [showVariableDialog, setShowVariableDialog] = useState(false);
  const [showImageDialog, setShowImageDialog] = useState(false);
  const [showShopifyProductDialog, setShowShopifyProductDialog] = useState(false);
  const [shopifyProductSearch, setShopifyProductSearch] = useState('');
  const [shopifyProducts, setShopifyProducts] = useState<ShopifyCatalogProduct[]>([]);
  const [shopifyProductsLoading, setShopifyProductsLoading] = useState(false);
  const [shopifyProductsError, setShopifyProductsError] = useState('');
  const [showModeWarningDialog, setShowModeWarningDialog] = useState(false);
  const [previewDevice, setPreviewDevice] = useState<'desktop' | 'tablet' | 'mobile'>('desktop');
  const [imageUrl, setImageUrl] = useState('');
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [customVariable, setCustomVariable] = useState('');
  const [defaultValue, setDefaultValue] = useState('');
  const [selectedContactId, setSelectedContactId] = useState<string>('');
  const [previewUpdateTrigger, setPreviewUpdateTrigger] = useState(0);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Fetch available contact fields using SWR
  const {fields: availableFields, fieldDetails} = useContactFields();

  // Surface Liquid syntax errors while editing. Saving rejects an unparseable template
  // anyway, so the alternative is learning about a typo from a 400 after the fact.
  const syntaxIssue = useTemplateValidation(htmlContent);

  // Fields that parse but resolve to nothing: a typo, or a field so few contacts carry
  // that the template is blank for most of the audience. Only shown once the template
  // parses — a broken template makes every reference in it suspect.
  const fieldWarnings = useTemplateFieldWarnings(htmlContent, fieldDetails);

  // A trigger being completed (`{%ema` with its menu open) is not valid Liquid yet.
  // Reporting that as an error would contradict the menu offering to finish it.
  const [suggestionOpen, setSuggestionOpen] = useState(false);
  useEffect(() => subscribeSuggestionOpen(setSuggestionOpen), []);

  // Fetch contacts for preview using SWR.
  // When the campaign targets a segment, scope the dropdown to that segment's
  // members; otherwise fall back to all contacts in the project.
  const {contacts: allContacts} = useContacts({limit: 50});
  const {contacts: segmentContacts} = useSegmentContacts(segmentId);
  const contacts = segmentId ? segmentContacts : allContacts;

  useEffect(() => {
    if (fieldDetails.length > 0) {
      setAvailableVariables(fieldDetails);
    }
  }, [fieldDetails]);

  // Clear the preview selection when the chosen contact is no longer in the
  // available list (e.g. the segment changed). Otherwise the preview stays
  // stuck rendering a contact that's no longer selectable in the dropdown.
  useEffect(() => {
    if (selectedContactId && !contacts.some(c => c.id === selectedContactId)) {
      setSelectedContactId('');
    }
  }, [contacts, selectedContactId]);

  const {data: config} = useConfig();
  const canUploadImages = Boolean(config?.features.storage.s3Enabled);

  useEffect(() => {
    if (!showShopifyProductDialog) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      setShopifyProductsLoading(true);
      setShopifyProductsError('');
      try {
        const params = new URLSearchParams({limit: '24'});
        if (shopifyProductSearch.trim()) params.set('q', shopifyProductSearch.trim());
        const response = await fetch(`${SHOPIFY_CATALOG_ENDPOINT}?${params.toString()}`, {
          method: 'GET',
          mode: 'cors',
          headers: {Accept: 'application/json'},
          signal: controller.signal,
        });
        if (!response.ok) throw new Error('Não foi possível carregar o catálogo.');
        const payload = (await response.json()) as {products?: ShopifyCatalogProduct[]};
        setShopifyProducts(Array.isArray(payload.products) ? payload.products : []);
      } catch (error) {
        if (!controller.signal.aborted) {
          setShopifyProductsError(error instanceof Error ? error.message : 'Não foi possível carregar o catálogo.');
          setShopifyProducts([]);
        }
      } finally {
        if (!controller.signal.aborted) setShopifyProductsLoading(false);
      }
    }, 220);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [showShopifyProductDialog, shopifyProductSearch]);

  const editor = useEditor({
    immediatelyRender: false,
    extensions: [
      StarterKit.configure({
        heading: {
          levels: [1, 2, 3],
        },
      }),
      TextAlign.configure({
        types: ['heading', 'paragraph'],
        alignments: ['left', 'center', 'right', 'justify'],
      }),
      Color,
      TextStyle,
      Link.extend({
        addAttributes() {
          return {
            ...this.parent?.(),
            emailButton: {
              default: false,
              parseHTML: element => element.classList.contains('button'),
              renderHTML: attributes => attributes.emailButton ? {
                class: 'button',
                style: 'display:inline-block;padding:12px 24px;background-color:#ad3567;color:#ffffff;text-decoration:none;border-radius:6px;font-weight:600;margin:8px 0;',
              } : {},
            },
          };
        },
      }).configure({
        openOnClick: false,
        HTMLAttributes: {
          rel: 'noopener noreferrer',
        },
      }),
      ResizableImage,
      Variable,
      VariableMention,
      LogicMention,
      Placeholder.configure({
        placeholder: placeholder || 'Escreva seu próximo e-mail',
      }),
    ],
    // Only initialize with content if starting in visual mode
    // If starting in HTML mode (due to custom HTML), keep editor empty
    content: initialMode === 'visual' ? value || '' : '',
    editorProps: {
      attributes: {
        class: 'prose prose-sm max-w-none focus:outline-none min-h-[400px] px-4 py-3 text-neutral-900',
      },
    },
    onUpdate: ({editor}) => {
      const html = editor.getHTML();
      onChange(html);
      setHtmlContent(html);
      // Trigger preview update
      setPreviewUpdateTrigger(prev => prev + 1);
    },
  });

  // Update editor content when value prop changes from outside
  useEffect(() => {
    if (editor && value !== editor.getHTML() && value !== htmlContent) {
      // Only update editor if in visual mode or if value is simple HTML
      const isCustomHtml = detectCustomHtmlPatterns(value);

      if (!isCustomHtml && mode === 'visual') {
        editor.commands.setContent(value || '');
      }

      // Always update htmlContent to stay in sync
      setHtmlContent(value);

      // If custom HTML is detected and we're in visual mode, switch to HTML mode
      if (isCustomHtml && mode === 'visual') {
        setMode('html');
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, editor]);

  // Use the same pattern detection as initialization (no editor manipulation)
  const detectCustomHtml = (html: string): boolean => {
    return detectCustomHtmlPatterns(html);
  };

  const handleModeToggle = () => {
    if (mode === 'visual') {
      // Switching to HTML mode
      const currentHtml = editor?.getHTML() || '';
      setHtmlContent(currentHtml);
      setMode('html');
    } else {
      // Switching to visual mode - check if custom HTML will be lost
      if (detectCustomHtml(htmlContent)) {
        setShowModeWarningDialog(true);
      } else {
        switchToVisualMode();
      }
    }
  };

  const switchToVisualMode = () => {
    // Only switch if we have an editor and html content
    if (editor) {
      editor.commands.setContent(htmlContent || '');
      onChange(htmlContent);
      setMode('visual');
    }
    setShowModeWarningDialog(false);
  };

  const stayInHtmlMode = () => {
    // Explicitly stay in HTML mode and just close the dialog
    setShowModeWarningDialog(false);
    // Ensure we're in HTML mode
    if (mode !== 'html') {
      setMode('html');
    }
  };

  const handleHtmlChange = (newHtml: string) => {
    setHtmlContent(newHtml);
    onChange(newHtml);
  };

  const insertVariable = (varName: string, withDefault?: boolean) => {
    if (editor) {
      // Insert the variable placeholder as text with optional default value
      const variableText = withDefault && defaultValue ? `{{${varName} ?? ${defaultValue}}}` : `{{${varName}}}`;
      editor.chain().focus().insertContent(variableText).run();
      setShowVariableDialog(false);
      setCustomVariable('');
      setDefaultValue('');
    }
  };

  const handleImageUpload = async () => {
    if (!imageFile && !imageUrl) return;

    if (imageUrl) {
      // Insert external URL
      (editor?.chain().focus() as any).setImage({src: imageUrl}).run();
      setImageUrl('');
      setShowImageDialog(false);
    } else if (imageFile) {
      try {
        // Upload to S3/Minio
        const formData = new FormData();
        formData.append('image', imageFile);

        const response = await network.upload<{url: string; key: string}>('POST', '/uploads/image', formData);

        // Insert the uploaded image URL
        (editor?.chain().focus() as any).setImage({src: response.url}).run();
        setImageFile(null);
        setShowImageDialog(false);
      } catch (error) {
        console.error('Failed to upload image:', error);
          alert('Não foi possível enviar a imagem. Tente novamente.');
      }
    }
  };

  const insertShopifyProduct = (product: ShopifyCatalogProduct) => {
    if (!editor) return;
    const image = product.imageUrl
      ? `<img src="${escapeEmailHtml(product.imageUrl)}" alt="${escapeEmailHtml(product.imageAlt || product.title)}" width="600" class="email-image" />`
      : '';
    const minPrice = formatCatalogPrice(product.priceMin);
    const maxPrice = formatCatalogPrice(product.priceMax);
    const price = minPrice && maxPrice && minPrice !== maxPrice ? `${minPrice} a ${maxPrice}` : minPrice;
    const content = [
      image ? `<p>${image}</p>` : '',
      `<h3>${escapeEmailHtml(product.title)}</h3>`,
      product.category ? `<p>${escapeEmailHtml(product.category)}</p>` : '',
      price ? `<p><strong>${escapeEmailHtml(price)}</strong></p>` : '',
      `<p><a href="${escapeEmailHtml(product.url)}" class="button">COMPRAR AGORA</a></p>`,
    ].filter(Boolean).join('');
    editor.chain().focus().insertContent(content).run();
    setShowShopifyProductDialog(false);
    setShopifyProductSearch('');
  };

  const replaceVariables = (text: string, contactData: Record<string, unknown>) => {
    return renderTemplate(text, contactData);
  };

  const getPreviewHtml = () => {
    const currentHtml = mode === 'visual' ? editor?.getHTML() || '' : htmlContent;
    if (!selectedContactId) return currentHtml;

    const contact = contacts.find(c => c.id === selectedContactId);
    if (!contact) return currentHtml;

    const contactData = {
      email: contact.email,
      unsubscribed: (contact as {subscribed?: boolean}).subscribed ? 'No' : 'Yes',
      unsubscribeUrl: `${window.location.origin}/unsubscribe/${contact.id}`,
      subscribeUrl: `${window.location.origin}/subscribe/${contact.id}`,
      manageUrl: `${window.location.origin}/manage/${contact.id}`,
      data: contact.data || {},
      ...((contact.data as Record<string, unknown> | null) || {}),
    };

    return replaceVariables(currentHtml, contactData);
  };

  const getPreviewSubject = () => {
    if (!subject || !selectedContactId) return subject || '';

    const contact = contacts.find(c => c.id === selectedContactId);
    if (!contact) return subject;

    const contactData = {
      email: contact.email,
      unsubscribed: (contact as {subscribed?: boolean}).subscribed ? 'No' : 'Yes',
      unsubscribeUrl: `${window.location.origin}/unsubscribe/${contact.id}`,
      subscribeUrl: `${window.location.origin}/subscribe/${contact.id}`,
      manageUrl: `${window.location.origin}/manage/${contact.id}`,
      data: contact.data || {},
      ...((contact.data as Record<string, unknown> | null) || {}),
    };

    return replaceVariables(subject, contactData);
  };

  const getPreviewContainerWidth = () => {
    // Return the actual width the iframe should have (for media queries)
    switch (previewDevice) {
      case 'mobile':
        return '375px';
      case 'tablet':
        return '768px';
      case 'desktop':
      default:
        return '1200px'; // Standard desktop email width
    }
  };

  // Ref for the preview iframe
  const previewIframeRef = useRef<HTMLIFrameElement>(null);

  // Update iframe content when preview changes
  useEffect(() => {
    if (previewIframeRef.current && selectedContactId) {
      const iframe = previewIframeRef.current;
      const iframeDoc = iframe.contentDocument || iframe.contentWindow?.document;

      if (iframeDoc) {
        const previewContent = getPreviewHtml();
        const fullHtml = wrapEmailWithStyles(previewContent);

        iframeDoc.open();
        iframeDoc.write(fullHtml);
        iframeDoc.close();

        // Auto-adjust iframe height to content. Reset to a small value first so
        // body content that uses % / vh heights doesn't lock the iframe to its
        // previous size (which would otherwise cause the iframe to grow by the
        // padding offset on every preview-device switch).
        const adjustHeight = () => {
          if (!iframe.contentWindow) return;
          iframe.style.height = '0px';
          const doc = iframe.contentWindow.document;
          const height = Math.max(
            doc.body?.scrollHeight ?? 0,
            doc.documentElement?.scrollHeight ?? 0,
          );
          iframe.style.height = `${Math.max(400, height + 40)}px`;
        };

        const timeouts = [
          window.setTimeout(adjustHeight, 100),
          window.setTimeout(adjustHeight, 300),
        ];
        iframe.contentWindow?.addEventListener('load', adjustHeight);

        return () => {
          timeouts.forEach(window.clearTimeout);
          iframe.contentWindow?.removeEventListener('load', adjustHeight);
        };
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedContactId, htmlContent, mode, previewDevice, previewUpdateTrigger]);

  return (
    <div className="border border-neutral-200 rounded-lg bg-white">
      {/* Mode toggle */}
      <div className="border-b border-neutral-200 bg-neutral-50 p-2 flex flex-col sm:flex-row justify-between sm:items-center gap-2">
        <div className="flex gap-1">
          <Button
            type="button"
            variant={mode === 'visual' ? 'default' : 'ghost'}
            size="sm"
            onClick={() => mode === 'html' && handleModeToggle()}
          >
            <Eye className="h-4 w-4 sm:mr-2" />
            <span className="hidden sm:inline">Visual</span>
          </Button>
          <Button
            type="button"
            variant={mode === 'html' ? 'default' : 'ghost'}
            size="sm"
            onClick={() => mode === 'visual' && handleModeToggle()}
          >
            <Code2 className="h-4 w-4 sm:mr-2" />
            <span className="hidden sm:inline">HTML</span>
          </Button>
        </div>
        <div className="flex items-center gap-2 flex-1 sm:flex-none">
          <Label htmlFor="preview-contact" className="text-xs text-neutral-600 whitespace-nowrap">
            Pré-visualizar como:
          </Label>
          <Select
            value={selectedContactId || 'none'}
            onValueChange={val => setSelectedContactId(val === 'none' ? '' : val)}
          >
            <SelectTrigger id="preview-contact" className="h-8 w-full sm:w-[200px] text-xs">
              <SelectValue placeholder="Selecionar contato…" />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="none">
                <span className="text-neutral-500">Sem pré-visualização</span>
              </SelectItem>
              {contacts.map(contact => (
                <SelectItem key={contact.id} value={contact.id}>
                  {contact.email}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      </div>

      {/* Template syntax errors, reported as you type rather than on save */}
      {syntaxIssue && !suggestionOpen && (
        <div className="flex items-start gap-2 border-t border-red-200 bg-red-50 px-4 py-2.5">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-red-600" />
          <div className="min-w-0 space-y-1">
            <p className="text-xs font-medium text-red-800">{syntaxIssue.message}</p>
            {syntaxIssue.excerpt && (
              <code className="block truncate rounded border border-red-200 bg-white px-1.5 py-0.5 font-mono text-xs text-red-900">
                {syntaxIssue.excerpt}
              </code>
            )}
            <p className="text-[11px] text-red-700">
              {/* Line numbers only exist in the HTML editor's gutter. */}
              {mode === 'html' && syntaxIssue.line !== undefined
                ? `Linha ${syntaxIssue.line}, coluna ${syntaxIssue.column} — não será possível salvar até corrigir.`
                : 'Não será possível salvar até corrigir.'}
            </p>
          </div>
        </div>
      )}

      {/* Field references that parse but will not resolve */}
      {!syntaxIssue && !suggestionOpen && fieldWarnings.length > 0 && (
        <div className="flex items-start gap-2 border-t border-amber-200 bg-amber-50 px-4 py-2.5">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
          <div className="min-w-0 space-y-1">
            {fieldWarnings.map(warning => (
              <p key={warning.field} className="text-xs text-amber-900">
                {warning.message}
              </p>
            ))}
            <p className="text-[11px] text-amber-700">O envio continua disponível. Este aviso não impede o salvamento.</p>
          </div>
        </div>
      )}

      {/* Editor content */}
      {mode === 'visual' ? (
        <>
          <Toolbar
            editor={editor}
            onInsertVariable={() => setShowVariableDialog(true)}
            onInsertImage={() => setShowImageDialog(true)}
            onInsertProduct={() => setShowShopifyProductDialog(true)}
            canUploadImages={canUploadImages}
          />
          <div className="min-h-[400px] max-h-[600px] overflow-y-auto">
            <EditorContent editor={editor} />
          </div>
          {selectedContactId && (
            <>
              <div className="border-t border-neutral-200 bg-neutral-100 px-4 py-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-medium text-neutral-600">Pré-visualização</p>
                    <span className="text-xs text-neutral-500">
                      ({previewDevice === 'mobile' ? '375px' : previewDevice === 'tablet' ? '768px' : '1200px'})
                    </span>
                  </div>
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      variant={previewDevice === 'mobile' ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => setPreviewDevice('mobile')}
                      className="h-7 w-7 p-0"
                      title="Celular (375px)"
                    >
                      <Smartphone className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant={previewDevice === 'tablet' ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => setPreviewDevice('tablet')}
                      className="h-7 w-7 p-0"
                      title="Tablet (768px)"
                    >
                      <Tablet className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant={previewDevice === 'desktop' ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => setPreviewDevice('desktop')}
                      className="h-7 w-7 p-0"
                      title="Computador (1200px)"
                    >
                      <Monitor className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
              <div className="p-4 bg-neutral-50 flex justify-center items-start overflow-auto min-h-[400px]">
                <div
                  className="transition-all duration-300"
                  style={{
                    width: getPreviewContainerWidth(),
                    maxWidth: '100%',
                  }}
                >
                  <div className="bg-white rounded-lg border border-neutral-300 shadow-lg overflow-hidden">
                    {/* Email Header Preview */}
                    {(subject || from || replyTo) && (
                      <div className="bg-neutral-50 border-b border-neutral-200 p-4 space-y-2">
                        {subject && (
                          <div className="flex items-start justify-between">
                            <div className="flex-1">
                              <p className="text-xs text-neutral-500 uppercase tracking-wide font-medium">Assunto</p>
                              <p className="text-base font-semibold text-neutral-900 mt-1">{getPreviewSubject()}</p>
                            </div>
                          </div>
                        )}
                        {(from || replyTo) && (
                          <div className="flex gap-6 pt-2 border-t border-neutral-200">
                            {from && (
                              <div>
                                <p className="text-xs text-neutral-500">De</p>
                                <p className="text-sm text-neutral-900 mt-0.5">{from}</p>
                              </div>
                            )}
                            {replyTo && (
                              <div>
                                <p className="text-xs text-neutral-500">Responder para</p>
                                <p className="text-sm text-neutral-900 mt-0.5">{replyTo}</p>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    <iframe
                      ref={previewIframeRef}
                      className="w-full border-0"
                      style={{
                        minHeight: '400px',
                        height: '100%',
                      }}
                      title="Pré-visualização do e-mail"
                    />
                  </div>
                </div>
              </div>
            </>
          )}
        </>
      ) : (
        <>
          <div className="min-h-[400px] max-h-[600px] overflow-hidden">
            <HtmlEditor
              value={htmlContent}
              onChange={handleHtmlChange}
              placeholder={placeholder || 'Escreva seu próximo e-mail'}
            />
          </div>
          {selectedContactId && (
            <>
              <div className="border-t border-neutral-200 bg-neutral-100 px-4 py-2">
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2">
                    <p className="text-xs font-medium text-neutral-600">Pré-visualização</p>
                    <span className="text-xs text-neutral-500">
                      ({previewDevice === 'mobile' ? '375px' : previewDevice === 'tablet' ? '768px' : '1200px'})
                    </span>
                  </div>
                  <div className="flex gap-1">
                    <Button
                      type="button"
                      variant={previewDevice === 'mobile' ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => setPreviewDevice('mobile')}
                      className="h-7 w-7 p-0"
                      title="Celular (375px)"
                    >
                      <Smartphone className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant={previewDevice === 'tablet' ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => setPreviewDevice('tablet')}
                      className="h-7 w-7 p-0"
                      title="Tablet (768px)"
                    >
                      <Tablet className="h-3.5 w-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant={previewDevice === 'desktop' ? 'default' : 'ghost'}
                      size="sm"
                      onClick={() => setPreviewDevice('desktop')}
                      className="h-7 w-7 p-0"
                      title="Computador (1200px)"
                    >
                      <Monitor className="h-3.5 w-3.5" />
                    </Button>
                  </div>
                </div>
              </div>
              <div className="p-4 bg-neutral-50 flex justify-center items-start overflow-auto min-h-[400px]">
                <div
                  className="transition-all duration-300"
                  style={{
                    width: getPreviewContainerWidth(),
                    maxWidth: '100%',
                  }}
                >
                  <div className="bg-white rounded-lg border border-neutral-300 shadow-lg overflow-hidden">
                    {/* Email Header Preview */}
                    {(subject || from || replyTo) && (
                      <div className="bg-neutral-50 border-b border-neutral-200 p-4 space-y-2">
                        {subject && (
                          <div className="flex items-start justify-between">
                            <div className="flex-1">
                              <p className="text-xs text-neutral-500 uppercase tracking-wide font-medium">Assunto</p>
                              <p className="text-base font-semibold text-neutral-900 mt-1">{getPreviewSubject()}</p>
                            </div>
                          </div>
                        )}
                        {(from || replyTo) && (
                          <div className="flex gap-6 pt-2 border-t border-neutral-200">
                            {from && (
                              <div>
                                <p className="text-xs text-neutral-500">De</p>
                                <p className="text-sm text-neutral-900 mt-0.5">{from}</p>
                              </div>
                            )}
                            {replyTo && (
                              <div>
                                <p className="text-xs text-neutral-500">Responder para</p>
                                <p className="text-sm text-neutral-900 mt-0.5">{replyTo}</p>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    )}
                    <iframe
                      ref={previewIframeRef}
                      className="w-full border-0"
                      style={{
                        minHeight: '400px',
                        height: '100%',
                      }}
                      title="Pré-visualização do e-mail"
                    />
                  </div>
                </div>
              </div>
            </>
          )}
        </>
      )}

      {/* Variable insertion dialog */}
      <Dialog open={showVariableDialog} onOpenChange={setShowVariableDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Inserir variável</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label className="text-sm font-medium mb-2 block">Variáveis comuns</Label>
              <div className="grid grid-cols-2 gap-2">
                {commonVariables.map(v => (
                  <Button
                    key={v.name}
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => insertVariable(v.name)}
                    className="justify-start"
                  >
                    <code className="text-xs">{`{{${v.name}}}`}</code>
                  </Button>
                ))}
              </div>
            </div>

            {availableFields.length > 0 && (
              <div>
                <Label className="text-sm font-medium mb-2 block">Campos do contato</Label>
                <div className="grid grid-cols-2 gap-2 max-h-48 overflow-y-auto">
                  {availableFields
                    .filter(field => !commonVariables.some(v => v.name === field))
                    .map(field => (
                      <Button
                        key={field}
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => insertVariable(field)}
                        className="justify-start"
                      >
                        <code className="text-xs">{`{{${field}}}`}</code>
                      </Button>
                    ))}
                </div>
              </div>
            )}
            <div>
              <Label htmlFor="custom-var" className="text-sm font-medium mb-2 block">
                Variável personalizada
              </Label>
              <div className="space-y-2">
                <Input
                  id="custom-var"
                  value={customVariable}
                  onChange={e => setCustomVariable(e.target.value)}
                  placeholder="Nome da variável (ex.: firstName)"
                  onKeyDown={e => {
                    if (e.key === 'Enter' && customVariable) {
                      insertVariable(customVariable, true);
                    }
                  }}
                />
                <Input
                  id="default-value"
                  value={defaultValue}
                  onChange={e => setDefaultValue(e.target.value)}
                  placeholder="Valor padrão (opcional, ex.: Amiga)"
                  onKeyDown={e => {
                    if (e.key === 'Enter' && customVariable) {
                      insertVariable(customVariable, true);
                    }
                  }}
                />
                <Button
                  type="button"
                  onClick={() => customVariable && insertVariable(customVariable, true)}
                  disabled={!customVariable}
                  className="w-full"
                >
                  Inserir variável
                </Button>
              </div>
              <p className="text-xs text-neutral-500 mt-2">
                As variáveis são substituídas pelos valores reais no envio. Use{' '}
                <code className="text-xs bg-neutral-100 px-1 rounded">{'{{name ?? default}}'}</code> syntax for fallback
                como valor alternativo.
              </p>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Mode switch warning dialog */}
      <Dialog
        open={showModeWarningDialog}
        onOpenChange={open => {
          // Only allow closing (not opening) and ensure we stay in current mode
          if (!open) {
            setShowModeWarningDialog(false);
          }
        }}
      >
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>O modo visual pode alterar seu HTML</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div className="bg-amber-50 border border-amber-200 rounded-lg p-3">
              <p className="text-sm text-amber-800 font-medium">O editor visual pode remover ou reescrever:</p>
              <ul className="text-sm text-amber-700 mt-2 ml-4 list-disc space-y-1">
                <li>Elementos e atributos HTML personalizados</li>
                <li>Estilos em linha e classes CSS</li>
                <li>Estruturas de tabela complexas</li>
                <li>Formatação ou layout personalizado</li>
              </ul>
            </div>

            <div className="flex gap-2 justify-end">
              <Button type="button" variant="outline" onClick={stayInHtmlMode}>
                Continuar no modo HTML
              </Button>
              <Button type="button" variant="destructive" onClick={switchToVisualMode}>
                Mudar mesmo assim
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Image insertion dialog */}
      <Dialog open={showImageDialog} onOpenChange={setShowImageDialog}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>Inserir imagem</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <div>
              <Label htmlFor="image-url" className="text-sm font-medium mb-2 block">
                URL da imagem
              </Label>
              <Input
                id="image-url"
                value={imageUrl}
                onChange={e => setImageUrl(e.target.value)}
                placeholder="https://example.com/image.jpg"
                type="url"
              />
            </div>

            {canUploadImages && (
              <>
                <div className="relative">
                  <div className="absolute inset-0 flex items-center">
                    <span className="w-full border-t border-neutral-200" />
                  </div>
                  <div className="relative flex justify-center text-xs uppercase">
                    <span className="bg-white px-2 text-neutral-500">Ou envie um arquivo</span>
                  </div>
                </div>

                <div>
                  <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={e => {
                      const file = e.target.files?.[0];
                      if (file) {
                        setImageFile(file);
                        setImageUrl('');
                      }
                    }}
                    className="hidden"
                  />
                  <Button
                    type="button"
                    variant="outline"
                    onClick={() => fileInputRef.current?.click()}
                    className="w-full"
                  >
                    <Upload className="h-4 w-4 mr-2" />
                    Escolher arquivo
                  </Button>
                  {imageFile && (
                    <div className="mt-2 flex items-center justify-between p-2 bg-neutral-50 rounded border border-neutral-200">
                      <span className="text-sm text-neutral-700 truncate">{imageFile.name}</span>
                      <Button type="button" variant="ghost" size="sm" onClick={() => setImageFile(null)}>
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  )}
                </div>
              </>
            )}

            <div className="flex gap-2 justify-end">
              <Button type="button" variant="outline" onClick={() => setShowImageDialog(false)}>
                Cancelar
              </Button>
              <Button type="button" onClick={handleImageUpload} disabled={!imageUrl && !imageFile}>
                Inserir
              </Button>
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Shopify retail product picker */}
      <Dialog open={showShopifyProductDialog} onOpenChange={setShowShopifyProductDialog}>
        <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>Inserir produto da loja varejo</DialogTitle>
          </DialogHeader>
          <div className="space-y-4">
            <Input
              value={shopifyProductSearch}
              onChange={event => setShopifyProductSearch(event.target.value)}
              placeholder="Buscar por produto ou categoria"
              aria-label="Buscar produto Shopify"
            />
            {shopifyProductsError && <p role="alert" className="text-sm text-red-700">{shopifyProductsError}</p>}
            {shopifyProductsLoading && <p className="text-sm text-neutral-500">Carregando produtos…</p>}
            {!shopifyProductsLoading && !shopifyProductsError && shopifyProducts.length === 0 && (
              <p className="text-sm text-neutral-500">Nenhum produto encontrado.</p>
            )}
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              {shopifyProducts.map(product => (
                <button
                  key={product.id}
                  type="button"
                  onMouseDown={event => event.preventDefault()}
                  onClick={() => insertShopifyProduct(product)}
                  className="flex gap-3 rounded-lg border border-neutral-200 p-3 text-left transition hover:border-pink-400 hover:bg-pink-50/40"
                >
                  {product.imageUrl ? (
                    // eslint-disable-next-line @next/next/no-img-element
                    <img src={product.imageUrl} alt="" className="h-20 w-16 rounded object-cover" />
                  ) : <span className="h-20 w-16 rounded bg-neutral-100" />}
                  <span className="min-w-0 flex-1">
                    <span className="block line-clamp-2 text-sm font-medium text-neutral-900">{product.title}</span>
                    <span className="mt-1 block text-xs text-neutral-500">{product.category || product.productType || 'Moda fitness'}</span>
                    <span className="mt-2 block text-sm font-semibold text-neutral-800">
                      {product.priceMin ? formatCatalogPrice(product.priceMin) : 'Ver no site'}
                      {product.priceMax && product.priceMax !== product.priceMin ? ` – ${formatCatalogPrice(product.priceMax)}` : ''}
                    </span>
                    {!product.available && <span className="mt-1 block text-xs text-amber-700">Sem estoque disponível</span>}
                  </span>
                </button>
              ))}
            </div>
          </div>
        </DialogContent>
      </Dialog>

      {/* Custom styles for editor */}
      <style jsx global>{`
        .variable-highlight {
          background-color: #dbeafe;
          color: #1e40af;
          padding: 2px 6px;
          border-radius: 3px;
          font-family: 'Courier New', monospace;
          font-size: 14px;
        }

        .variable-placeholder {
          display: inline;
          background-color: #dbeafe;
          color: #1e40af;
          padding: 2px 6px;
          border-radius: 3px;
          font-family: 'Courier New', monospace;
          font-size: 14px;
        }

        /*
         * Logic tags are structure, not data, so they read as a different kind of thing
         * from the blue value chips above rather than as a second accent colour.
         * Decoration-only: these never appear in the sent email, where the tag has
         * already been rendered away.
         */
        .logic-highlight {
          background-color: #f5f5f5;
          color: #171717;
          padding: 2px 6px;
          border-radius: 3px;
          border: 1px solid #e5e5e5;
          font-family: 'Courier New', monospace;
          font-size: 13px;
        }

        .ProseMirror table {
          border-collapse: collapse;
          width: 100%;
          margin: 16px 0;
        }

        .ProseMirror th,
        .ProseMirror td {
          border: 1px solid #e5e7eb;
          padding: 8px 12px;
          text-align: left;
          min-width: 100px;
        }

        .ProseMirror th {
          background-color: #f3f4f6;
          font-weight: 600;
        }

        .ProseMirror .selectedCell {
          background-color: #e0e7ff;
        }

        .ProseMirror img {
          max-width: 100%;
          height: auto;
          display: block;
          margin: 16px 0;
        }

        /* Resizable image styles */
        .resizable-image-wrapper {
          display: block;
          margin: 16px 0;
        }

        .resizable-image-container {
          display: inline-block;
          position: relative;
          max-width: 100%;
        }

        .resizable-image-container.selected {
          outline: 2px solid #3b82f6;
          outline-offset: 2px;
        }

        .resizable-image-container img {
          margin: 0;
        }

        .ProseMirror:focus {
          outline: none;
        }

        .ProseMirror p.is-editor-empty:first-child::before {
          color: #9ca3af;
          content: attr(data-placeholder);
          float: left;
          height: 0;
          pointer-events: none;
        }

        /* Variable autocomplete styles */
        .tippy-box[data-theme~='variable-suggestion'] {
          background-color: white;
          border: 1px solid #e5e7eb;
          border-radius: 8px;
          box-shadow:
            0 4px 6px -1px rgba(0, 0, 0, 0.07),
            0 2px 4px -1px rgba(0, 0, 0, 0.04);
          padding: 4px;
          max-height: 320px;
          overflow-y: auto;
        }

        .tippy-box[data-theme~='variable-suggestion'] .tippy-content {
          padding: 0;
        }

        .suggestion-menu {
          width: 320px;
          display: flex;
          flex-direction: column;
          gap: 1px;
        }

        .suggestion-row {
          display: flex;
          flex-direction: column;
          gap: 2px;
          padding: 7px 10px;
          cursor: pointer;
          border-radius: 4px;
          /* Selection follows the pointer, so this only ever paints one row. */
          transition: background-color 0.12s ease-out;
        }

        /* Matches the focus:bg-neutral-100 used by Select and DropdownMenu: the same
           gesture gets the same highlight. Legible on its own because pointer movement
           moves the selection, so this is the only painted row rather than one of two
           competing ones. */
        .suggestion-row.is-selected {
          background-color: #f5f5f5;
        }

        .suggestion-row-head {
          display: flex;
          align-items: baseline;
          justify-content: space-between;
          gap: 12px;
        }

        .suggestion-row-label {
          font-size: 13px;
          line-height: 1.3;
          color: #171717;
        }

        .suggestion-row-meta {
          flex-shrink: 0;
          font-size: 11px;
          color: #525252;
          font-variant-numeric: tabular-nums;
        }

        .suggestion-row-syntax {
          font-family: 'Courier New', monospace;
          font-size: 11px;
          line-height: 1.3;
          color: #525252;
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .suggestion-empty {
          padding: 12px;
          text-align: center;
          color: #525252;
          font-size: 13px;
        }

        @media (prefers-reduced-motion: reduce) {
          .suggestion-row {
            transition: none;
          }
        }

        .variable-mention {
          background-color: #dbeafe;
          color: #1e40af;
          padding: 2px 6px;
          border-radius: 3px;
          font-family: 'Courier New', monospace;
          font-size: 14px;
        }
      `}</style>
    </div>
  );
}
