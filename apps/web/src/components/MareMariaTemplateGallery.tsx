import {Button, Card, CardContent, CardDescription, CardHeader, CardTitle} from '@plunk/ui';
import {ArrowUpRight, Code2} from 'lucide-react';
import Link from 'next/link';
import {mareMariaStarterTemplates} from '../lib/mareMariaTemplates';

export function MareMariaTemplateGallery() {
  return (
    <section aria-labelledby="mare-maria-starters" className="space-y-4">
      <div className="flex flex-col gap-1 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-xs font-semibold uppercase tracking-[0.18em] text-[#8d6a61]">Maré Maria</p>
          <h2 id="mare-maria-starters" className="mt-1 text-xl font-semibold text-neutral-900">Modelos para começar</h2>
          <p className="mt-1 max-w-2xl text-sm text-neutral-500">
            Quatro estruturas responsivas com a identidade da marca. Use direto em uma campanha ou salve uma cópia na biblioteca para editar e reutilizar.
          </p>
        </div>
        <span className="text-xs text-neutral-400">HTML para e-mail • descadastro nativo Plunk</span>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {mareMariaStarterTemplates.map((template, index) => (
          <Card key={template.key} className="overflow-hidden border-neutral-200 bg-white shadow-sm">
            <div className="relative h-44 overflow-hidden border-b border-neutral-100 bg-[#f5f2ef]">
              <iframe
                title={`Prévia do modelo ${template.name}`}
                srcDoc={template.body}
                sandbox=""
                loading="lazy"
                className="pointer-events-none absolute left-1/2 top-0 h-[600px] w-[600px] origin-top-left -translate-x-1/2 scale-[0.34] border-0 bg-[#f5f2ef]"
              />
              <span className="absolute left-3 top-3 rounded-full border border-white/80 bg-white/90 px-2.5 py-1 text-[10px] font-semibold uppercase tracking-[0.14em] text-[#6c514a] shadow-sm">
                {index === 0 ? 'História' : index === 1 ? 'Produtos' : index === 2 ? 'Promoção' : 'Favoritos'}
              </span>
            </div>
            <CardHeader className="space-y-1.5 pb-2">
              <CardTitle className="text-base">{template.name.replace('Maré Maria — ', '')}</CardTitle>
              <CardDescription className="min-h-10 text-xs leading-5">{template.description}</CardDescription>
            </CardHeader>
            <CardContent className="flex flex-wrap gap-2 pt-2">
              <Button asChild size="sm" className="flex-1 bg-[#25211f] hover:bg-[#403936]">
                <Link href={`/campaigns/create?starter=${template.key}`}>
                  Usar em campanha <ArrowUpRight className="ml-1 h-3.5 w-3.5" />
                </Link>
              </Button>
              <Button asChild size="sm" variant="outline" className="flex-1">
                <Link href={`/templates/create?starter=${template.key}`}>
                  <Code2 className="mr-1 h-3.5 w-3.5" /> Editar e salvar
                </Link>
              </Button>
            </CardContent>
          </Card>
        ))}
      </div>
    </section>
  );
}
