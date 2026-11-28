import { useEffect, useState, useSyncExternalStore, type FormEvent } from 'react';
import { AuthError, getAuth, PASSWORD_MIN_LENGTH, passwordProblem, postponePasswordOffer, setPassword, shouldOfferPassword } from '../api/auth';
import { Button, Dialog, Field, Input, toast } from '../ui';

/**
 * Heslo pro přihlášení. Okno se nabídne samo po přihlášení kódem nebo odkazem z e-mailu, dokud účet heslo nemá
 * (personál a vlastník platformy; „Teď ne“ nabídku odloží o 30 dní), a otevře se i z účtu („Heslo“).
 * Pravidla hesla vynucuje Supabase Auth (délka, písmena i číslice, ne heslo z úniků dat).
 */

type Mode = 'offer' | 'change';
let state: { open: boolean; mode: Mode } = { open: false, mode: 'change' };
const listeners = new Set<() => void>();
const subscribe = (l: () => void): (() => void) => {
  listeners.add(l);
  return () => listeners.delete(l);
};
const set = (next: { open: boolean; mode: Mode }): void => {
  state = next;
  listeners.forEach((l) => l());
};

/** Otevře okno pro nastavení nebo změnu hesla (z účtu). */
export function openPasswordDialog(): void {
  set({ open: true, mode: 'change' });
}

/** Po přihlášení bez hesla okno jednou nabídne (viz shouldOfferPassword). */
export function PasswordOffer(): null {
  useEffect(() => {
    if (shouldOfferPassword()) set({ open: true, mode: 'offer' });
  }, []);
  return null;
}

export function PasswordDialog(): JSX.Element {
  const { open, mode } = useSyncExternalStore(subscribe, () => state);
  const [password, setPw] = useState('');
  const [again, setAgain] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setPw('');
    setAgain('');
    setError(null);
  }, [open]);

  const close = (): void => {
    if (busy) return;
    if (mode === 'offer') postponePasswordOffer();
    set({ open: false, mode });
  };

  const submit = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault();
    const problem = passwordProblem(password) ?? (password !== again ? 'Hesla se neshodují.' : null);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await setPassword(password);
      set({ open: false, mode });
      toast.success('Heslo je uložené. Příště se přihlásíte e-mailem a heslem.');
    } catch (err) {
      setError(err instanceof AuthError ? err.message : 'Heslo se nepodařilo uložit. Zkuste to prosím znovu.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={close}
      size="sm"
      title={mode === 'offer' ? 'Nastavte si heslo' : 'Heslo pro přihlášení'}
      description={
        mode === 'offer'
          ? 'Příště se přihlásíte e-mailem a heslem, bez čekání na e-mail. Když heslo zapomenete, přihlásíte se zase kódem.'
          : 'Zadejte nové heslo. Když ho zapomenete, přihlásíte se kódem z e-mailu a nastavíte si jiné.'
      }
      footer={
        <>
          <Button variant="ghost" onClick={close} disabled={busy}>
            {mode === 'offer' ? 'Teď ne' : 'Zrušit'}
          </Button>
          <Button variant="primary" icon="lock" loading={busy} onClick={() => void submit()}>
            Uložit heslo
          </Button>
        </>
      }
    >
      <form className="auth__form" onSubmit={(e) => void submit(e)} noValidate>
        {/* pro správce hesel: ke kterému účtu heslo patří */}
        <input type="email" autoComplete="username" value={getAuth()?.email ?? ''} readOnly hidden />
        <Field label="Nové heslo" hint={`Aspoň ${PASSWORD_MIN_LENGTH} znaků, písmena i číslice.`}>
          <Input type="password" autoComplete="new-password" value={password} onValueChange={setPw} />
        </Field>
        <Field label="Heslo znovu" error={error ?? undefined}>
          <Input type="password" autoComplete="new-password" value={again} onValueChange={setAgain} />
        </Field>
        <button type="submit" hidden />
      </form>
    </Dialog>
  );
}
