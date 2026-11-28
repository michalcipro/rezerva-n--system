import { useEffect, useMemo, useState } from 'react';
import { BASE_PATH } from '../../api/config';
import { tenantUrl } from '../../api/tenant';
import { moduleOn } from '../../engine/modules';
import { dateOf } from '../../engine/time';
import { useClinic, useNow, useStore } from '../../store/hooks';
import { Button, Callout, Dialog, Field, Input, RadioCards, Segmented } from '../../ui';
import { defaultLegalInput, generateLegalTexts, type HealthMode, type LegalDraft, type LegalInput } from './legalGenerator';

/**
 * Vytvoření obchodních podmínek a informace o zpracování osobních údajů z nastavení provozovny.
 * Doplní se jen to, co aplikace nezná (druh služeb, oprávnění, obor živnosti); zbytek – storno pravidla,
 * omluvenky, platby, permanentky, kredit, čekací listina – je přesně podle nastavení.
 */
export function LegalGeneratorDialog({ open, onClose, onCreate, overwrite }: { open: boolean; onClose: () => void; onCreate: (draft: LegalDraft) => void; overwrite: boolean }): JSX.Element {
  const clinic = useClinic();
  const now = useNow();
  const tenant = useStore((s) => s.tenant);
  const portalUrl = tenant?.slug ? tenantUrl(tenant.slug) : `${location.origin}${BASE_PATH}`;
  const [input, setInput] = useState<LegalInput>(() => defaultLegalInput(clinic, portalUrl, dateOf(now)));

  useEffect(() => {
    if (open) setInput(defaultLegalInput(clinic, portalUrl, dateOf(now)));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const draft = useMemo(() => (open ? generateLegalTexts(clinic, input) : null), [open, clinic, input]);
  const set = <K extends keyof LegalInput>(key: K, value: LegalInput[K]): void => setInput((i) => ({ ...i, [key]: value }));
  const setPermit = (key: keyof LegalInput['permit'], value: string): void => setInput((i) => ({ ...i, permit: { ...i.permit, [key]: value } }));
  const z = input.health !== 'n';
  const n = input.health !== 'z';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="Vytvořit texty podle nastavení"
      description="Storno pravidla, omluvenky, platby, permanentky, kredit i čekací listina se převezmou přesně z Nastavení – stejnými větami, jaké klient vidí v aplikaci. Doplňte jen to, co aplikace neví."
      footer={
        <>
          <Button variant="secondary" onClick={onClose}>
            Zpět
          </Button>
          <Button
            variant="primary"
            icon="file"
            onClick={() => {
              if (draft) onCreate(draft);
            }}
          >
            {overwrite ? 'Vytvořit a nahradit rozepsané' : 'Vytvořit texty'}
          </Button>
        </>
      }
    >
      <div className="set-legalgen">
        <RadioCards<HealthMode>
          legend="Jaké služby poskytujete?"
          value={input.health}
          onChange={(v) => set('health', v)}
          options={[
            { value: 'z', title: 'Zdravotní', description: 'Fyzioterapie a další zdravotní služby (oprávnění od krajského úřadu nebo magistrátu).' },
            { value: 'n', title: 'Nezdravotní', description: 'Masáže, fitness, lekce, kosmetika – na živnostenský list.' },
            { value: 'both', title: 'Zdravotní i nezdravotní', description: 'Např. fyzioterapie a k tomu masáže nebo tréninky.' },
          ]}
        />
        {z && (
          <div className="set-legalgen__grid">
            <Field label="Oprávnění k zdravotním službám vydal" hint="Např. Magistrát hl. m. Prahy, Krajský úřad Středočeského kraje">
              <Input value={input.permit.authority} onValueChange={(v) => setPermit('authority', v)} placeholder="Krajský úřad … – odbor zdravotnictví" />
            </Field>
            <Field label="Datum vydání">
              <Input value={input.permit.date} onValueChange={(v) => setPermit('date', v)} placeholder="1. 2. 2020" />
            </Field>
            <Field label="Číslo jednací">
              <Input value={input.permit.ref} onValueChange={(v) => setPermit('ref', v)} placeholder="Č. j. z rozhodnutí" />
            </Field>
          </div>
        )}
        {input.health === 'both' && (
          <Field label="Které služby jsou zdravotní" hint="Ve 4. pádě – doplní se do věty „… poskytujeme jako poskytovatel zdravotních služeb“.">
            <Input value={input.healthServices} onValueChange={(v) => set('healthServices', v)} placeholder="fyzioterapii a rázovou vlnu" />
          </Field>
        )}
        {n && (
          <Field label="Obor živnosti" hint="Jak ho máte v živnostenském rejstříku.">
            <Input value={input.tradeField} onValueChange={(v) => set('tradeField', v)} placeholder="Masérské, rekondiční a regenerační služby" />
          </Field>
        )}
        {moduleOn(clinic, 'packages') && (
          <Field label="Nevyčerpané vstupy po skončení platnosti permanentky">
            <Segmented
              aria-label="Nevyčerpané vstupy"
              size="sm"
              value={input.unusedEntries}
              onChange={(v) => set('unusedEntries', v as LegalInput['unusedEntries'])}
              options={[
                { value: 'refund', label: 'Na žádost vrátíme (doporučeno)' },
                { value: 'forfeit', label: 'Propadají' },
              ]}
            />
          </Field>
        )}
        <div className="set-legalgen__grid">
          <Field label="Verze">
            <Input value={input.version} onValueChange={(v) => set('version', v)} />
          </Field>
          <Field label="Účinné od">
            <Input type="date" value={input.effective} onValueChange={(v) => set('effective', v || dateOf(now))} />
          </Field>
        </div>
        {draft && draft.missing.length > 0 && (
          <Callout tone="warning" icon="alert" title="Ještě chybí">
            {draft.missing.join(', ')}. V textu zůstanou jako [DOPLŇTE …] a texty nepůjde uložit, dokud je nedoplníte – údaje o firmě v Nastavení → Fakturační údaje, ostatní tady.
          </Callout>
        )}
        {draft && draft.warnings.length > 0 && (
          <Callout tone="info" icon="info" title="Zkontrolujte nastavení">
            <ul className="set-legalgen__list">
              {draft.warnings.map((w) => (
                <li key={w}>{w}</li>
              ))}
            </ul>
          </Callout>
        )}
        <p className="muted set-legalgen__note">
          Texty vzniknou z ověřených šablon a vašeho nastavení. Před zveřejněním je projděte; u nejasností (např. zdravotní služby, výše poplatků) doporučujeme kontrolu advokátem. Když později změníte storno pravidla
          nebo nabídku, vytvořte texty znovu – aplikace vás upozorní.
        </p>
      </div>
    </Dialog>
  );
}
