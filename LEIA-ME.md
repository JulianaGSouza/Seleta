# Seleta — escolha as melhores fotos para seus álbuns

App web (PWA) que funciona no computador e no celular. Você traz fotos do Google Fotos, compara as parecidas (vendo o grupo inteiro ou em pares) e exporta só as escolhidas, em qualidade original, para uma pasta do Google Drive.

## O que já está pronto (versão de teste)

- **Projetos**: vários projetos, cada um com todas as decisões. Dá para continuar em qualquer aparelho.
- **Importar**: login com Google e Google Photos Picker API. O app guarda o ID de cada foto. Se o acesso vencer, você seleciona as mesmas fotos de novo e o app reconecta cada uma pelo ID (ou, se preciso, por nome + data), sem perder decisões.
- **Pré-seleção (opcional)**: todas as fotos importadas já entram na seleção. Se quiser tirar algumas antes, passe uma foto por vez. Deslize para a direita para manter e para a esquerda para descartar. Também há botões e as teclas ← →. Tem desfazer (Z), contador e "toque para ampliar". Nada é apagado do Google Fotos.
- **Comparar parecidas**: uma IA pequena (DINOv2-small, ~23 MB, baixada do Hugging Face só na primeira vez) roda no navegador, num Web Worker, e gera um vetor por miniatura; os vetores ficam só no aparelho (IndexedDB). Um grupo só se forma quando TODAS as fotos são parecidas entre si (cosseno ≥ 0,90 / 0,80 / 0,70 para Bem parecidas / Normal / Mais amplo, dentro de 5 / 20 / 90 min), com no máximo 12 fotos por grupo. Uma foto pode estar em mais de um grupo; se sair em um, aparece como "Saiu em outro grupo" nos outros, e um par já resolvido com "as duas" não é perguntado de novo. Sem a IA (sem internet ou aparelho antigo), o app usa o hash perceptual (dHash) e avisa. Dá para ver o grupo inteiro numa grade (Fica / Sai em cada foto, toque para ampliar) ou comparar em pares, como um torneio: esquerda, direita, as duas ou nenhuma. O zoom é sincronizado (pinça, roda do mouse ou duplo toque). Há progresso por grupo e três níveis de agrupamento.
- **Salvar**: cada decisão é salva na hora no aparelho e, logo depois, num arquivo JSON no **seu** Google Drive (pasta "Seleta (dados do app — não apagar)"). Se você usar dois aparelhos, as cópias se juntam decisão por decisão.
- **Revisar**: seleção final, mantidas, descartadas e as que saíram na comparação. Dá para mudar de ideia em qualquer foto.
- **Exportar**: para uma pasta nova (ou uma existente, se você configurar a chave de API). Os originais vêm com `=d` (vídeos com `=dv`), sem recompressão, com o nome e a data originais. O envio é retomável, com barra de progresso e pausa, e continua sozinho quando a internet volta. Nada é enviado duas vezes: cada arquivo leva uma marca e a pasta é conferida antes de enviar.
- **Modo demonstração**: 30 fotos geradas no próprio aparelho, para testar sem conta Google.

**Permissões pedidas** (só estas duas): `photospicker.mediaitems.readonly` e `drive.file`. O app só enxerga no Drive os arquivos e as pastas que ele mesmo criou ou que você escolheu.

**Nenhuma foto fica no servidor.** O servidor só repassa os bytes, sem guardar nada. As miniaturas ficam num cache temporário do navegador, que se limpa sozinho.

## Por que existe um servidorzinho

As URLs de mídia do Google Fotos exigem o cabeçalho `Authorization` e **não liberam CORS**, então o navegador não consegue buscá-las direto. O `server.js` (Node, sem dependências) serve o app e tem a rota `/api/media`. Essa rota repassa o pedido ao Google com o token **do próprio usuário** e devolve os bytes. Ela só aceita endereços `*.googleusercontent.com`.

Se preferir hospedar o app como site estático (GitHub Pages, Netlify), use o `proxy-worker.js` na Cloudflare e ajuste `MEDIA_PROXY` em `js/config.js`.

## Passo a passo para testar (uns 15 minutos)

### 1. Google Cloud
1. Acesse https://console.cloud.google.com e crie um projeto (ex.: "Seleta").
2. Em **APIs e serviços → Biblioteca**, ative a **Photos Picker API** e a **Google Drive API**.
3. Em **Tela de consentimento OAuth** (Google Auth Platform):
   - escolha o tipo **Externo** e o status **Em teste**;
   - adicione seu e-mail em **Usuários de teste**;
   - em **Escopos**, adicione `.../auth/photospicker.mediaitems.readonly` e `.../auth/drive.file`.
4. Em **Credenciais → Criar credenciais → ID do cliente OAuth**, escolha **Aplicativo da Web**. Em **Origens JavaScript autorizadas**, coloque:
   - `http://localhost:8080` (para testar no computador);
   - o endereço HTTPS onde o app vai ficar (para usar no celular).
5. Copie o **Client ID** (termina em `.apps.googleusercontent.com`).

### 2. Rodar
```bash
cd seleta
node server.js          # precisa do Node 18 ou mais novo
```
Abra http://localhost:8080. Cole o Client ID na tela inicial (ou coloque em `js/config.js`) e toque em **Entrar com Google**.

### 3. Roteiro do teste
1. **Novo projeto** → **Escolher no Google Fotos**. Selecione umas 30 fotos e toque em **Concluído**.
2. **Pré-seleção**: decida algumas fotos e feche a aba no meio do caminho.
3. Abra de novo: o projeto continua de onde parou. No celular (veja abaixo), entre com a mesma conta e veja o mesmo progresso.
4. Na **Revisão**, deixe umas 5 fotos na seleção final.
5. **Exportar** → **Criar pasta nova** → **Exportar 5 fotos**. Pause no meio, depois toque em **Continuar**. Confira a pasta no Drive: os arquivos estão lá, sem duplicatas, com o nome e a data originais.
6. Depois de 1 hora, tente ver uma foto que não estava no cache. O app pede para **Reconectar fotos**. Selecione as mesmas fotos e as decisões continuam lá.

### 4. No celular
O login do Google exige HTTPS. Opções:
- **Render, Railway ou Fly.io**: publique esta pasta como app Node (comando `node server.js`). Coloque a URL gerada nas origens autorizadas do OAuth.
- **Teste rápido**: `npx cloudflared tunnel --url http://localhost:8080` gera uma URL HTTPS temporária. Adicione essa URL às origens autorizadas.

Para instalar como app: no Android (Chrome), use **Instalar app**. No iPhone (Safari), use **Compartilhar → Adicionar à Tela de Início**.

## Limitações conhecidas

- O Google remove a **localização (GPS)** dos arquivos baixados pela API.
- **Live Photos** e fotos com movimento vêm só como foto. **RAW** e **vídeos** podem não vir idênticos ao original.
- As URLs das fotos valem **60 minutos**. Depois disso, as miniaturas já vistas continuam no cache, mas o resto pede reconexão.
- O seletor permite até 2.000 itens por vez. Para mais, adicione em várias rodadas (**Adicionar mais fotos**).
- A exportação passa pelo aparelho (baixa e envia). No celular, prefira Wi-Fi e deixe a tela aberta.
- O app em modo "Em teste" no Google funciona só para os usuários de teste cadastrados. Para abrir ao público, é preciso a verificação do Google.

## Estrutura

```
index.html, manifest.webmanifest, sw.js   PWA
css/app.css                               visual (claro/escuro)
js/main.js        telas e navegação       js/store.js     projetos, autosave, mescla
js/auth.js        login Google            js/drive.js     Drive: dados e exportação
js/photos.js      Picker e mídia          js/thumbs.js    miniaturas em lotes + cache
js/swipe.js       pré-seleção             js/compare.js   comparar parecidas
js/similar.js     agrupamento             js/embed.js + js/embed-worker.js   IA no navegador
test/             testes (node --test test/*.test.mjs)
js/similar.js     hash e torneio          js/zoom.js      zoom sincronizado
js/review.js      revisão                 js/exporter.js  exportação retomável
js/importer.js    importar e reconectar   js/demo.js      modo demonstração
server.js         servidor + proxy        proxy-worker.js proxy na Cloudflare
```
