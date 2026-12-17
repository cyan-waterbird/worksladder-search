const origin = 'https://cyan-waterbird.github.io'
const headers = {'Access-Control-Allow-Origin':origin,'Cache-Control':'no-store'}
const reply = (body,status=200)=>Response.json(body,{status,headers})

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url)
    if (url.pathname === '/') return reply({service:'WorksLadder',configured:Boolean(env.TMDB_TOKEN)})
    if (url.pathname !== '/tmdb' || request.method !== 'GET') return reply({},404)
    if (request.headers.get('Origin') !== origin) return reply({},403)
    const type = url.searchParams.get('type')
    const q = (url.searchParams.get('q') || '').trim()
    if (!['movie','tv'].includes(type) || q.length > 100) return reply({},400)
    if (!env.TMDB_TOKEN) return reply({},503)
    const {success} = await env.LIMIT.limit({key:request.headers.get('CF-Connecting-IP') || 'unknown'})
    if (!success) return reply({},429)
    const path = q ? 'search/'+type : type+'/popular'
    const upstream = new URL('https://api.themoviedb.org/3/'+path)
    upstream.searchParams.set('language','zh-CN')
    upstream.searchParams.set('include_adult','false')
    if (q) upstream.searchParams.set('query',q)
    const key = new Request(url.origin+'/cache-cyan/'+path+upstream.search)
    const cache = caches.default
    const hit = await cache.match(key)
    if (hit) return hit
    let stage='credential'
    try {
      const token = env.TMDB_TOKEN.trim().replace(/^["']|["']$/g,'').replace(/^Bearer\s+/i,'').replace(/\s/g,'')
      const auth = {Accept:'application/json'}
      if (/^[a-f0-9]{32}$/i.test(token)) upstream.searchParams.set('api_key',token)
      else if (/^[\w-]+\.[\w-]+\.[\w-]+$/.test(token)) auth.Authorization='Bearer '+token
      else return reply({error:'credential_format'},503)
      stage='fetch'
      const res = await fetch(upstream.href,{redirect:'manual',headers:auth})
      if (!res.ok) return reply({upstreamStatus:res.status},res.status===429?429:502)
      stage='decode'
      const data = await res.json()
      const results = data.results.filter(x=>!x.adult && x.poster_path).map(
        ({id,title,name,release_date,first_air_date,poster_path})=>({id,title,name,release_date,first_air_date,poster_path}))
      const response = Response.json({results},{headers:{...headers,'Cache-Control':'public, max-age=900'}})
      ctx.waitUntil(cache.put(key,response.clone()).catch(()=>{}))
      return response
    } catch {return reply({error:stage},502)}
  }
}
