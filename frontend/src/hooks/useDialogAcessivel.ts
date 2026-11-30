import { useEffect, useEffectEvent, useRef } from 'react';

const focaveis = 'button, input, select, textarea, a[href], [tabindex]';
const pilhaDialogos: HTMLElement[] = [];

export function useDialogAcessivel(aberto: boolean, onFechar: () => void, ocupado = false) {
  const ref = useRef<HTMLDivElement>(null);
  const fechar = useEffectEvent(() => { if (!ocupado) onFechar(); });

  useEffect(() => {
    const dialogo = ref.current;
    if (!aberto || !dialogo) return;
    const acionador = document.activeElement;
    pilhaDialogos.push(dialogo);
    dialogo.focus();

    function tratarTecla(evento: KeyboardEvent) {
      if (!dialogo || evento.defaultPrevented) return;
      if (document.querySelector('.swal2-container')) return;
      // Somente o diálogo no topo da pilha responde a Escape e Tab (suporte a modais empilhados)
      if (pilhaDialogos[pilhaDialogos.length - 1] !== dialogo) return;

      if (evento.key === 'Escape') {
        evento.preventDefault();
        evento.stopPropagation();
        fechar();
        return;
      }
      if (evento.key !== 'Tab') return;
      const controles = [...dialogo.querySelectorAll<HTMLElement>(focaveis)].filter(elemento =>
        elemento.tabIndex >= 0 && !elemento.matches(':disabled') && elemento.getClientRects().length > 0
      );
      const primeiro = controles[0];
      const ultimo = controles.at(-1);
      const foco = document.activeElement;
      if (!primeiro || !ultimo) {
        evento.preventDefault();
      } else if (!controles.some(elemento => elemento === foco) || foco === (evento.shiftKey ? primeiro : ultimo)) {
        evento.preventDefault();
        (evento.shiftKey ? ultimo : primeiro).focus();
      }
    }

    document.addEventListener('keydown', tratarTecla);
    return () => {
      document.removeEventListener('keydown', tratarTecla);
      const idx = pilhaDialogos.lastIndexOf(dialogo);
      if (idx !== -1) pilhaDialogos.splice(idx, 1);
      if (acionador instanceof HTMLElement && acionador.isConnected) acionador.focus();
    };
  }, [aberto]);

  return ref;
}
