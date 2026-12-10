# Ficha da Chrome Web Store

Rascunho de 2026-12-02. Atualizado em 2026-12-09 21:10 BRT: item criado como rascunho no painel (conta jvxavierr@gmail.com), id `cmaafpfpdkmmpnldbaplddkdlemfcmoo`, pacote 0.6.2, ficha, capturas, privacidade e instruções de teste preenchidas pelo Lince no Zen. Não enviado para análise.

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
- Capturas (2026-12-09 19:17 BRT): cinco propostas em `loja/capturas/`, todas 1280×800, tiradas do canvas real com `tools/qa/qa.mjs` e os dados congelados do filme: `1-categoria`, `2-leitor`, `3-busca`, `4-camadas`, `5-claro`. Mostram salvos reais, com nome e foto de terceiros; João aprovou subir assim em 2026-12-09 19:30 BRT. A `3-busca` é a mais fraca: a busca apaga o que não bate e sobram poucos cartões acesos.
- Peça pequena de divulgação (440×280) e faixa (1400×560): opcionais; sem a pequena a extensão aparece depois das que têm. Não feitas.

## Pendências antes de enviar

- Conta de desenvolvedor, taxa única e verificação em duas etapas (do dono).
- Política de privacidade: o endereço da ficha aponta para a `main` e devolve 404 (conferido em 2026-12-09 19:10 BRT), porque `PRIVACIDADE.md` ainda está só no PR #1. Resolvido: o PR #1 entrou na `main` em 2026-12-09 (merge `a6a2a19`) e o endereço responde 200.
- Id público (resolvido em 2026-12-09): a loja deu `cmaafpfpdkmmpnldbaplddkdlemfcmoo`. `canvas/ext.js` tenta os dois ids (loja e desenvolvimento) e `host/install.sh` registra os dois em `allowed_origins`, lidos de `host/extension-id.txt`; a cópia de desenvolvimento mantém o `key` e o id antigo, sem perder os dados locais. Nota antiga: pelo guia do campo `key` (developer.chrome.com/docs/extensions/reference/manifest/key), o caminho é subir o zip como item novo sem publicar, abrir a aba Package, copiar a chave em "View public key" e colocá-la no `key` do `manifest.json`. A cópia de desenvolvimento passa a ter o id da loja. Depois, trocar o id em `host/extension-id.txt` e em `canvas/ext.js` (hoje `lkfnopdbbhjcnlkbbiobegoegjmimhhb`) e rodar `host/install.sh` de novo; sem isso o arquivo local e o `kipa.localhost` não funcionam para quem instalar pela loja.
- Pacote: `kipa-0.6.1.zip` conferido contra `src/`, `canvas/` e `icons/` em 2026-12-09, sem diferença.
- Interface só em português por enquanto.

## Enviado para análise (2026-12-09 20:00 BRT)

Status no painel: "Revisão pendente", com publicação automática depois da aprovação, visibilidade pública, sem custo. E-mail de contato jvxavierr@gmail.com verificado; as três declarações de uso de dados marcadas. O pacote 0.6.2 saiu da branch `feat/kipa-loja-id`, ainda sem commit.

### Antes faltava (2026-12-09 21:10 BRT)

- E-mail de contato do editor em Configurações, verificado por link no próprio e-mail. Fica público na página da loja.
- As três declarações de uso de dados na aba Privacidade (não vende nem transfere a terceiros; não usa para fim alheio ao propósito; não usa para crédito ou empréstimo).
- Clique em "Enviar para análise".
