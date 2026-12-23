//! The same measurement with iroh: the phone throws its endpoint away, builds one with the same key and asks the PC
//! for one small answer. `iroh-resumes pc`, then `iroh-resumes phone ID RELAY TIMES [RELAY_ONLY]` on the other side.
use iroh::{
    Endpoint, EndpointAddr, RelayMode, RelayUrl, SecretKey, TransportAddr,
    endpoint::{Connection, presets},
};
use n0_error::{Result, StdResultExt};
use std::time::{Duration, Instant};

const ALPN: &[u8] = b"ovis-trial/0";

async fn endpoint(key: &SecretKey, relay: Option<&RelayUrl>) -> Result<Endpoint> {
    let mut b = Endpoint::builder(presets::N0).secret_key(key.clone()).alpns(vec![ALPN.to_vec()]);
    if let Some(r) = relay {
        b = b.relay_mode(RelayMode::Custom(r.clone().into()));
    }
    Ok(b.bind().await?)
}

async fn answer(conn: Connection) -> Result<()> {
    loop {
        let (mut send, mut recv) = conn.accept_bi().await.anyerr()?;
        let got = recv.read_to_end(1000).await.anyerr()?;
        send.write_all(&got).await.anyerr()?;
        send.finish().anyerr()?;
    }
}

async fn ask(conn: &Connection) -> Result<()> {
    let (mut send, mut recv) = conn.open_bi().await.anyerr()?;
    send.write_all(&[7; 200]).await.anyerr()?;
    send.finish().anyerr()?;
    recv.read_to_end(1000).await.anyerr()?;
    Ok(())
}

#[tokio::main]
async fn main() -> Result<()> {
    let args: Vec<String> = std::env::args().collect();
    let key = SecretKey::generate();
    if args[1] == "pc" {
        let relay = args.get(2).map(|r| r.parse().expect("relay URL"));
        let pc = endpoint(&key, relay.as_ref()).await?;
        pc.online().await;
        println!("{} {}", pc.id(), pc.addr().relay_urls().next().expect("a relay"));
        while let Some(incoming) = pc.accept().await {
            tokio::spawn(async move {
                if let Ok(conn) = incoming.await {
                    let _ = answer(conn).await;
                }
            });
        }
        return Ok(());
    }
    let relay: RelayUrl = args[3].parse().expect("relay URL");
    let pc = EndpointAddr::from_parts(args[2].parse().expect("id"), [TransportAddr::Relay(relay.clone())]);
    let times: usize = args[4].parse().expect("times");
    for n in 0..times {
        let start = Instant::now();
        let mut attempts = 0;
        let (phone, conn) = loop {
            attempts += 1;
            let phone = endpoint(&key, Some(&relay)).await?;
            let limit = Duration::from_secs(if attempts == 1 { 8 } else { 12 });
            let attempt = async {
                let conn = phone.connect(pc.clone(), ALPN).await?;
                ask(&conn).await?;
                n0_error::Ok(conn)
            };
            match tokio::time::timeout(limit, attempt).await {
                Ok(Ok(conn)) => break (phone, conn),
                Ok(Err(e)) => println!("{n} attempt {attempts} failed: {e}"),
                Err(_) => println!("{n} attempt {attempts} took too long"),
            }
        };
        println!("{n} back {} ms attempts {attempts}", start.elapsed().as_millis());
        tokio::time::sleep(Duration::from_millis(700)).await;
        drop(conn);
        tokio::spawn(async move { phone.close().await });
    }
    Ok(())
}
