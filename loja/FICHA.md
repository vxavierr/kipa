# Ficha da Chrome Web Store

Rascunho de 2026-12-02. Textos para colar no painel do desenvolvedor. Nada aqui foi enviado.

## Pacote

`tools/pacote.sh` gera `loja/kipa-<versão>.zip` só com `manifest.json`, `src/`, `canvas/` e `icons/`, sem o campo `key`.

## Listagem

**Nome:** Kipa

**Resumo (até 132 caracteres):**
Seus salvos do X num canvas, organizados por categoria. Tudo fica no seu computador.

**Categoria:** Ferramentas (Tools)

**Idioma:** Português (Brasil)

**Descrição:**

O Kipa pega os posts que você salvou no X e coloca num canvas, separados por categoria. Você acha o que salvou sem rolar a lista de salvos.

O que ele faz:
- Lê os seus salvos sozinho. Você não exporta nem importa nada.
- Usa as suas pastas do X como categorias e classifica o resto.
- Mostra o post inteiro no canvas: texto, imagens e vídeo, sem abrir o X.
- Busca por texto e filtra por imagem, vídeo ou link.
- Ordena por mais recentes, mais salvos ou autor.

Como funciona:
- Você precisa estar logado no X neste navegador. O Kipa não pede senha.
- Para ler os salvos, ele abre a página de salvos do X numa aba em segundo plano e fecha quando termina. Isso acontece na instalação e depois de tempos em tempos, para pegar o que você salvou de novo.
- Tudo fica no armazenamento local do navegador. O Kipa não tem servidor e não envia nada para fora.

Para quem usa agentes de IA: o repositório tem um complemento opcional que grava os salvos num arquivo local, para o seu agente ler. Ele se instala por fora da loja e hoje cobre Linux e macOS.

Código aberto (MIT): https://github.com/vxavierr/kipa

## Privacidade

**Propósito único:**
Ler os posts salvos pelo usuário no X e organizá-los num canvas local.

**Justificativa de cada permissão:**

- `storage` e `unlimitedStorage`: guardar no navegador os posts salvos e a posição deles no canvas. Uma conta com milhares de salvos passa do limite padrão.
- `alarms`: reler os salvos de tempos em tempos, para incluir o que o usuário salvou depois.
- `nativeMessaging`: usado só se o usuário instalar o complemento opcional do repositório, que grava os salvos num arquivo local para os programas dele. Sem o complemento, a chamada falha em silêncio e nada muda.
- Acesso a `x.com` e `twitter.com`: ler a lista de salvos que a página do X carrega para o usuário logado.
- Acesso a `kipa.localhost`: endereço do próprio computador, usado só com o servidor local opcional do repositório.

**Código remoto:** não usa. Todo o código executado está no pacote. O leitor pode mostrar um post incorporado do X num iframe (`platform.twitter.com`).

**Dados tratados:** conteúdo de site (os posts salvos do usuário no X). Não vende, não transfere e não usa para outra finalidade.

**Política de privacidade:** https://github.com/vxavierr/kipa/blob/main/PRIVACIDADE.md

## Instruções de teste para o revisor

1. Entre numa conta do X que tenha posts salvos.
2. Instale a extensão. Ela abre a página de salvos numa aba em segundo plano e fecha ao terminar.
3. Clique no ícone da extensão: o canvas abre com os salvos por categoria.
4. O complemento de arquivo local e o endereço `kipa.localhost` são opcionais e não fazem parte do teste.

## Imagens

- Ícone da loja: `icons/icon-128.png` (pronto).
- Capturas: de 1 a 5, em 1280×800. Pendente da decisão sobre mostrar salvos reais.
- Peça pequena de divulgação (440×280) e faixa (1400×560): opcionais; sem a pequena a extensão aparece depois das que têm.

## Pendências antes de enviar

- Conta de desenvolvedor, taxa única e verificação em duas etapas (do dono).
- Depois do primeiro envio, a loja mostra o id público. Se for diferente do id de desenvolvimento, incluir o novo em `host/extension-id.txt` e em `canvas/ext.js`, senão o arquivo local e o `kipa.localhost` não funcionam para quem instalar pela loja.
- Interface só em português por enquanto.
