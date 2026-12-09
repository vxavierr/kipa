# Política de privacidade do Kipa

Atualizada em 2026-12-02.

O Kipa é uma extensão de navegador de código aberto que lê os posts que você salvou no X e os organiza num canvas dentro do seu navegador.

## O que o Kipa lê

Quando você está logado no X, o Kipa lê a lista de itens salvos da sua conta, do mesmo jeito que a página do X mostra para você: texto do post, autor, data, números públicos (curtidas, visualizações), endereços das imagens e dos vídeos, links e o nome das suas pastas de salvos.

O Kipa não lê mensagens diretas, senha, e-mail, telefone, nem posts que não estejam nos seus salvos. Ele não pede senha nem token.

## Onde isso fica

Tudo fica no seu computador:

- no armazenamento local da extensão, dentro do seu navegador;
- se você instalar o complemento opcional do repositório, também num arquivo na sua pasta de usuário, para que os seus próprios programas e agentes possam ler.

O Kipa não tem servidor. Nada do que ele lê é enviado para o autor da extensão nem para terceiros. Não há análise de uso, anúncios ou rastreamento.

## Com quem o seu navegador fala

- `x.com`: para ler os seus salvos, com a sessão que você já tem aberta.
- Os servidores de mídia do X: para mostrar as imagens e os vídeos dos posts salvos.
- `platform.twitter.com`: só quando você abre um post no leitor e o conteúdo dele não está completo, para mostrar o post incorporado do X.
- `kipa.localhost`: um endereço do seu próprio computador, usado só se você instalar o servidor local opcional.

## Como apagar

Remover a extensão apaga o armazenamento local dela. O arquivo opcional fica em `~/.local/share/kipa/` e pode ser apagado à mão.

## Contato

Dúvidas e problemas: https://github.com/vxavierr/kipa/issues
