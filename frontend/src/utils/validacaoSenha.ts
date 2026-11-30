export const MIN_SENHA_CHARS = 8;
export const MAX_SENHA_CHARS = 128;

export interface RequisitoSenhaItem {
  id: 'tamanho' | 'maiuscula' | 'minuscula' | 'numero' | 'especial' | 'sem_espacos' | 'confirmacao';
  texto: string;
  atendido: boolean;
}

export interface ResultadoValidacaoSenhaFrontend {
  valido: boolean;
  requisitos: RequisitoSenhaItem[];
  pendencias: string[];
  forca: number; // 0 a 5
}

export function avaliarSenhaForte(
  senha: string,
  confirmarSenha?: string
): ResultadoValidacaoSenhaFrontend {
  const tamanhoOk = senha.length >= MIN_SENHA_CHARS && senha.length <= MAX_SENHA_CHARS;
  const maiusculaOk = /[A-Z]/.test(senha);
  const minusculaOk = /[a-z]/.test(senha);
  const numeroOk = /[0-9]/.test(senha);
  const especialOk = /[^A-Za-z0-9\s]/.test(senha);
  const semEspacosOk = senha.length > 0 && !/\s/.test(senha);

  const requisitos: RequisitoSenhaItem[] = [
    {
      id: 'tamanho',
      texto: `Ter entre ${MIN_SENHA_CHARS} e ${MAX_SENHA_CHARS} caracteres`,
      atendido: tamanhoOk,
    },
    {
      id: 'maiuscula',
      texto: 'Pelo menos 1 letra maiúscula (A-Z)',
      atendido: maiusculaOk,
    },
    {
      id: 'minuscula',
      texto: 'Pelo menos 1 letra minúscula (a-z)',
      atendido: minusculaOk,
    },
    {
      id: 'numero',
      texto: 'Pelo menos 1 número (0-9)',
      atendido: numeroOk,
    },
    {
      id: 'especial',
      texto: 'Pelo menos 1 caractere especial (ex.: ! @ # $ % & * ?)',
      atendido: especialOk,
    },
    {
      id: 'sem_espacos',
      texto: 'Não conter espaços em branco',
      atendido: semEspacosOk,
    },
  ];

  if (confirmarSenha !== undefined) {
    requisitos.push({
      id: 'confirmacao',
      texto: 'Confirmação de senha idêntica à nova senha',
      atendido: senha.length > 0 && confirmarSenha === senha,
    });
  }

  const pendencias = requisitos.filter(r => !r.atendido).map(r => r.texto);
  const forca = [tamanhoOk, maiusculaOk, minusculaOk, numeroOk, especialOk].filter(Boolean).length;

  return {
    valido: pendencias.length === 0,
    requisitos,
    pendencias,
    forca,
  };
}
