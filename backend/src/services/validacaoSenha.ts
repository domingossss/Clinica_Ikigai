export const MIN_SENHA_CHARS = 8;
export const MAX_SENHA_CHARS = 128;

export interface RequisitoSenha {
  id: 'tamanho' | 'maiuscula' | 'minuscula' | 'numero' | 'especial' | 'sem_espacos';
  texto: string;
  atendido: boolean;
}

export interface ResultadoValidacaoSenha {
  valido: boolean;
  erro?: string;
  requisitos: RequisitoSenha[];
  pendencias: string[];
}

export interface OpcoesValidacaoSenha {
  minimo?: number;
  maximo?: number;
}

/**
 * Valida a política forte de senha conforme normas de segurança:
 * - Mínimo de 8 caracteres (ou mínimo customizado, ex.: 12 para admin CLI) e máximo de 128
 * - Pelo menos 1 letra maiúscula (A-Z)
 * - Pelo menos 1 letra minúscula (a-z)
 * - Pelo menos 1 número (0-9)
 * - Pelo menos 1 caractere especial (ex.: !@#$%&*?)
 * - Sem espaços em branco
 */
export function validarForcaSenha(
  senhaRaw: unknown,
  opcoes: OpcoesValidacaoSenha = {}
): ResultadoValidacaoSenha {
  const minimo = opcoes.minimo ?? MIN_SENHA_CHARS;
  const maximo = opcoes.maximo ?? MAX_SENHA_CHARS;
  const senha = typeof senhaRaw === 'string' ? senhaRaw : '';

  const requisitos: RequisitoSenha[] = [
    {
      id: 'tamanho',
      texto: `Ter entre ${minimo} e ${maximo} caracteres`,
      atendido: senha.length >= minimo && senha.length <= maximo,
    },
    {
      id: 'maiuscula',
      texto: 'Conter pelo menos 1 letra maiúscula (A-Z)',
      atendido: /[A-Z]/.test(senha),
    },
    {
      id: 'minuscula',
      texto: 'Conter pelo menos 1 letra minúscula (a-z)',
      atendido: /[a-z]/.test(senha),
    },
    {
      id: 'numero',
      texto: 'Conter pelo menos 1 número (0-9)',
      atendido: /[0-9]/.test(senha),
    },
    {
      id: 'especial',
      texto: 'Conter pelo menos 1 caractere especial (ex.: ! @ # $ % & * ?)',
      atendido: /[^A-Za-z0-9\s]/.test(senha),
    },
    {
      id: 'sem_espacos',
      texto: 'Não conter espaços em branco',
      atendido: senha.length > 0 && !/\s/.test(senha),
    },
  ];

  const pendencias = requisitos.filter(r => !r.atendido).map(r => r.texto);
  if (pendencias.length > 0) {
    return {
      valido: false,
      erro: `A senha não atende aos requisitos de segurança: ${pendencias.join('; ')}.`,
      requisitos,
      pendencias,
    };
  }

  return { valido: true, requisitos, pendencias: [] };
}
