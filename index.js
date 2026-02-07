const { Client, GatewayIntentBits, EmbedBuilder, ActionRowBuilder, ButtonBuilder, ButtonStyle, PermissionFlagsBits } = require('discord.js');

// Configuration - Remplace ces valeurs par les tiennes
const config = {
  token: process.env.DISCORD_BOT_TOKEN || 'TON_TOKEN_ICI',
  guildId: process.env.DISCORD_GUILD_ID || 'TON_GUILD_ID_ICI',
  staffRoleId: process.env.DISCORD_STAFF_ROLE_ID || 'TON_STAFF_ROLE_ID_ICI',
  transcriptChannelId: process.env.DISCORD_TRANSCRIPT_CHANNEL_ID || null, // Optionnel: salon pour les transcripts
};

const client = new Client({
  intents: [
    GatewayIntentBits.Guilds,
    GatewayIntentBits.GuildMessages,
    GatewayIntentBits.GuildMembers,
    GatewayIntentBits.MessageContent,
  ],
});

// Store claimed tickets
const claimedTickets = new Map();

// Store pending tickets (userId -> channelId) for users who haven't joined yet
const pendingTickets = new Map();

client.once('ready', async () => {
  console.log(`Bot connecte en tant que ${client.user.tag}`);
  console.log(`Serveur: ${config.guildId}`);
  console.log(`Staff Role: ${config.staffRoleId}`);
  console.log('Pret a gerer les tickets!');
  
  // Scan existing ticket channels to rebuild pendingTickets
  try {
    const guild = await client.guilds.fetch(config.guildId);
    const channels = await guild.channels.fetch();
    
    channels.forEach(channel => {
      if (channel && channel.name && channel.name.startsWith('ticket-')) {
        // Extract user ID from channel permissions if possible
        const userPerm = channel.permissionOverwrites?.cache?.find(p => p.type === 1);
        if (userPerm) {
          pendingTickets.set(userPerm.id, channel.id);
          console.log(`Ticket existant trouve: ${channel.name} pour user ${userPerm.id}`);
        }
      }
    });
    console.log(`${pendingTickets.size} tickets en attente charges.`);
  } catch (error) {
    console.error('Erreur lors du scan des tickets:', error);
  }
});

// Track invites to match new members with their tickets
let cachedInvites = new Map();

client.on('ready', async () => {
  // Cache all invites on startup
  try {
    const guild = await client.guilds.fetch(config.guildId);
    const invites = await guild.invites.fetch();
    invites.forEach(invite => {
      cachedInvites.set(invite.code, invite.uses);
    });
    console.log(`${cachedInvites.size} invitations cachees.`);
  } catch (error) {
    console.error('Erreur lors du cache des invitations:', error);
  }
});

// Handle new members joining - give them access to their ticket
client.on('guildMemberAdd', async (member) => {
  console.log(`Nouveau membre: ${member.user.tag} (${member.id})`);
  
  // Method 1: Check by exact Discord ID
  if (pendingTickets.has(member.id)) {
    const channelId = pendingTickets.get(member.id);
    console.log(`Ticket trouve par ID pour ${member.user.tag}: ${channelId}`);
    await giveTicketAccess(member, channelId);
    return;
  }
  
  // Method 2: Find which invite was used and match to ticket channel
  try {
    const guild = member.guild;
    const newInvites = await guild.invites.fetch();
    
    // Find the invite that was used (uses count increased)
    let usedInvite = null;
    newInvites.forEach(invite => {
      const cachedUses = cachedInvites.get(invite.code) || 0;
      if (invite.uses > cachedUses) {
        usedInvite = invite;
      }
    });
    
    // Update cache
    newInvites.forEach(invite => {
      cachedInvites.set(invite.code, invite.uses);
    });
    
    if (usedInvite && usedInvite.channel) {
      console.log(`Invitation utilisee: ${usedInvite.code} pour le salon ${usedInvite.channel.name}`);
      
      // Check if the invite was for a ticket channel
      if (usedInvite.channel.name.startsWith('ticket-')) {
        console.log(`Salon ticket detecte: ${usedInvite.channel.name}`);
        await giveTicketAccess(member, usedInvite.channel.id);
        
        // Also store for future reference
        pendingTickets.set(member.id, usedInvite.channel.id);
        return;
      }
    }
  } catch (error) {
    console.error('Erreur lors de la verification des invitations:', error);
  }
  
  // Method 3: Fallback - check all ticket channels and give access to the most recent one without a member
  try {
    const guild = member.guild;
    const channels = await guild.channels.fetch();
    
    const ticketChannels = channels.filter(c => c && c.name && c.name.startsWith('ticket-'));
    
    for (const [, channel] of ticketChannels) {
      if (!channel) continue;
      
      // Check if member already has access
      const perms = channel.permissionOverwrites?.cache;
      const memberPerm = perms?.find(p => p.type === 1 && p.id === member.id);
      
      if (!memberPerm) {
        // Check if the channel topic mentions this user or if there's a pending ticket
        const hasMemberPermission = perms?.filter(p => p.type === 1);
        
        // If the ticket has a user permission for someone not in the guild, this might be our user
        if (hasMemberPermission && hasMemberPermission.size > 0) {
          for (const [permId] of hasMemberPermission) {
            try {
              await guild.members.fetch(permId);
              // Member exists, not our ticket
            } catch {
              // Member doesn't exist in guild - this permission was set for someone who hasn't joined yet
              // Give access to the new member
              console.log(`Ticket orphelin trouve: ${channel.name} - Attribution a ${member.user.tag}`);
              await giveTicketAccess(member, channel.id);
              
              // Remove old permission and add new one
              try {
                await channel.permissionOverwrites.delete(permId);
              } catch {}
              
              pendingTickets.set(member.id, channel.id);
              return;
            }
          }
        }
      }
    }
    
    console.log(`Aucun ticket trouve pour ${member.user.tag}`);
  } catch (error) {
    console.error('Erreur lors de la recherche de tickets:', error);
  }
});

async function giveTicketAccess(member, channelId) {
  try {
    const channel = await member.guild.channels.fetch(channelId);
    if (channel) {
      await channel.permissionOverwrites.edit(member.id, {
        ViewChannel: true,
        SendMessages: true,
        ReadMessageHistory: true,
        AttachFiles: true,
      });
      
      await channel.send({
        content: `Bienvenue ${member} ! Vous avez maintenant acces a votre ticket. Un membre du staff va vous repondre bientot.`,
      });
      
      console.log(`Permissions accordees a ${member.user.tag} pour le ticket ${channel.name}`);
    }
  } catch (error) {
    console.error(`Erreur lors de l'attribution des permissions:`, error);
  }
}

// Handle ALL interactions
client.on('interactionCreate', async (interaction) => {
  console.log(`Interaction recue: ${interaction.type} - ${interaction.customId || 'N/A'}`);
  
  if (!interaction.isButton()) {
    console.log('Ce n\'est pas un bouton, ignorer.');
    return;
  }

  const customId = interaction.customId;
  console.log(`Bouton clique: ${customId}`);
  
  // Check if it's a ticket button
  if (!customId.startsWith('ticket_')) {
    console.log('Ce n\'est pas un bouton de ticket, ignorer.');
    return;
  }

  const [, action, ticketId] = customId.split('_');
  const channel = interaction.channel;
  const member = interaction.member;

  try {
    switch (action) {
      case 'claim':
        await handleClaim(interaction, ticketId, channel, member);
        break;
      case 'close':
        await handleClose(interaction, ticketId, channel, member);
        break;
      case 'transcript':
        await handleTranscript(interaction, ticketId, channel, member);
        break;
      default:
        await interaction.reply({ content: 'Action inconnue.', ephemeral: true });
    }
  } catch (error) {
    console.error('Erreur lors du traitement du bouton:', error);
    await interaction.reply({ 
      content: 'Une erreur est survenue lors du traitement de votre demande.', 
      ephemeral: true 
    }).catch(() => {});
  }
});

async function handleClaim(interaction, ticketId, channel, member) {
  // Check if user has staff role
  if (!member.roles.cache.has(config.staffRoleId)) {
    return interaction.reply({ 
      content: 'Vous n\'avez pas la permission de claim ce ticket.', 
      ephemeral: true 
    });
  }

  // Check if already claimed
  if (claimedTickets.has(channel.id)) {
    const claimedBy = claimedTickets.get(channel.id);
    return interaction.reply({ 
      content: `Ce ticket est deja pris en charge par <@${claimedBy}>.`, 
      ephemeral: true 
    });
  }

  // Claim the ticket
  claimedTickets.set(channel.id, member.id);

  // Update channel name
  const newName = channel.name.includes('-claimed') ? channel.name : `${channel.name}-claimed`;
  await channel.setName(newName).catch(() => {});

  // Create embed
  const claimEmbed = new EmbedBuilder()
    .setColor(0x00ff00)
    .setTitle('Ticket Pris en Charge')
    .setDescription(`Ce ticket a ete pris en charge par ${member}.`)
    .setTimestamp()
    .setFooter({ text: 'F2F RP - Systeme de Tickets' });

  // Update buttons
  const row = new ActionRowBuilder()
    .addComponents(
      new ButtonBuilder()
        .setCustomId(`ticket_claim_${ticketId}`)
        .setLabel(`Claim par ${member.displayName}`)
        .setStyle(ButtonStyle.Success)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(`ticket_close_${ticketId}`)
        .setLabel('Fermer')
        .setStyle(ButtonStyle.Danger)
        .setEmoji('🔒'),
      new ButtonBuilder()
        .setCustomId(`ticket_transcript_${ticketId}`)
        .setLabel('Transcript')
        .setStyle(ButtonStyle.Secondary)
        .setEmoji('📜'),
    );

  await interaction.update({ components: [row] });
  await channel.send({ embeds: [claimEmbed] });
}

async function handleClose(interaction, ticketId, channel, member) {
  // Check if user has staff role or is the ticket creator
  const isStaff = member.roles.cache.has(config.staffRoleId);
  
  if (!isStaff) {
    return interaction.reply({ 
      content: 'Vous n\'avez pas la permission de fermer ce ticket.', 
      ephemeral: true 
    });
  }

  // Send closing message
  const closeEmbed = new EmbedBuilder()
    .setColor(0xff0000)
    .setTitle('Ticket Ferme')
    .setDescription(`Ce ticket a ete ferme par ${member}.\nLe salon sera supprime dans 10 secondes.`)
    .setTimestamp()
    .setFooter({ text: 'F2F RP - Systeme de Tickets' });

  // Disable all buttons
  const row = new ActionRowBuilder()
    .addComponents(
      new ButtonBuilder()
        .setCustomId(`ticket_claim_${ticketId}`)
        .setLabel('Claim')
        .setStyle(ButtonStyle.Success)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(`ticket_close_${ticketId}`)
        .setLabel('Ferme')
        .setStyle(ButtonStyle.Danger)
        .setDisabled(true),
      new ButtonBuilder()
        .setCustomId(`ticket_transcript_${ticketId}`)
        .setLabel('Transcript')
        .setStyle(ButtonStyle.Secondary)
        .setDisabled(true),
    );

  await interaction.update({ components: [row] });
  await channel.send({ embeds: [closeEmbed] });

  // Save transcript before deleting
  await saveTranscript(channel, ticketId);

  // Delete channel after 10 seconds
  setTimeout(async () => {
    try {
      await channel.delete('Ticket ferme');
      claimedTickets.delete(channel.id);
    } catch (error) {
      console.error('Erreur lors de la suppression du salon:', error);
    }
  }, 10000);
}

async function handleTranscript(interaction, ticketId, channel, member) {
  // Check if user has staff role
  if (!member.roles.cache.has(config.staffRoleId)) {
    return interaction.reply({ 
      content: 'Vous n\'avez pas la permission de generer un transcript.', 
      ephemeral: true 
    });
  }

  await interaction.deferReply({ ephemeral: true });

  try {
    const transcript = await generateTranscript(channel, ticketId);
    
    if (config.transcriptChannelId) {
      const transcriptChannel = await client.channels.fetch(config.transcriptChannelId);
      if (transcriptChannel) {
        const transcriptEmbed = new EmbedBuilder()
          .setColor(0x5865f2)
          .setTitle(`Transcript - Ticket #${ticketId}`)
          .setDescription(`Transcript genere par ${member}`)
          .setTimestamp()
          .setFooter({ text: 'F2F RP - Systeme de Tickets' });

        await transcriptChannel.send({ 
          embeds: [transcriptEmbed],
          files: [{ attachment: Buffer.from(transcript), name: `transcript-ticket-${ticketId}.txt` }]
        });

        await interaction.editReply({ 
          content: `Transcript sauvegarde dans <#${config.transcriptChannelId}>!` 
        });
      }
    } else {
      // Send transcript in DM
      try {
        await member.send({ 
          content: `Voici le transcript du ticket #${ticketId}:`,
          files: [{ attachment: Buffer.from(transcript), name: `transcript-ticket-${ticketId}.txt` }]
        });
        await interaction.editReply({ content: 'Transcript envoye dans vos DMs!' });
      } catch {
        await interaction.editReply({ 
          content: 'Impossible d\'envoyer le transcript. Vos DMs sont peut-etre fermes.',
          files: [{ attachment: Buffer.from(transcript), name: `transcript-ticket-${ticketId}.txt` }]
        });
      }
    }
  } catch (error) {
    console.error('Erreur lors de la generation du transcript:', error);
    await interaction.editReply({ content: 'Erreur lors de la generation du transcript.' });
  }
}

async function generateTranscript(channel, ticketId) {
  const messages = await channel.messages.fetch({ limit: 100 });
  const sortedMessages = [...messages.values()].reverse();

  let transcript = `=== TRANSCRIPT DU TICKET #${ticketId} ===\n`;
  transcript += `Salon: ${channel.name}\n`;
  transcript += `Date: ${new Date().toLocaleString('fr-FR')}\n`;
  transcript += `${'='.repeat(50)}\n\n`;

  for (const message of sortedMessages) {
    const timestamp = message.createdAt.toLocaleString('fr-FR');
    const author = message.author.tag;
    const content = message.content || '[Embed/Fichier]';
    
    transcript += `[${timestamp}] ${author}:\n${content}\n\n`;
    
    // Include embeds
    if (message.embeds.length > 0) {
      for (const embed of message.embeds) {
        if (embed.title) transcript += `  [Embed] ${embed.title}\n`;
        if (embed.description) transcript += `  ${embed.description}\n`;
      }
      transcript += '\n';
    }
  }

  transcript += `${'='.repeat(50)}\n`;
  transcript += `Fin du transcript - ${messages.size} messages\n`;

  return transcript;
}

async function saveTranscript(channel, ticketId) {
  if (!config.transcriptChannelId) return;

  try {
    const transcript = await generateTranscript(channel, ticketId);
    const transcriptChannel = await client.channels.fetch(config.transcriptChannelId);
    
    if (transcriptChannel) {
      const embed = new EmbedBuilder()
        .setColor(0x5865f2)
        .setTitle(`Transcript - Ticket #${ticketId}`)
        .setDescription(`Ticket ferme et archive automatiquement.`)
        .addFields(
          { name: 'Salon', value: channel.name, inline: true },
          { name: 'Date', value: new Date().toLocaleString('fr-FR'), inline: true }
        )
        .setTimestamp()
        .setFooter({ text: 'F2F RP - Systeme de Tickets' });

      await transcriptChannel.send({ 
        embeds: [embed],
        files: [{ attachment: Buffer.from(transcript), name: `transcript-ticket-${ticketId}.txt` }]
      });
    }
  } catch (error) {
    console.error('Erreur lors de la sauvegarde du transcript:', error);
  }
}

// Simple HTTP server to receive ticket notifications from the website
const http = require('http');

const server = http.createServer(async (req, res) => {
  // CORS headers
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  
  if (req.method === 'OPTIONS') {
    res.writeHead(200);
    res.end();
    return;
  }
  
  if (req.method === 'POST' && req.url === '/register-ticket') {
    let body = '';
    req.on('data', chunk => body += chunk);
    req.on('end', () => {
      try {
        const data = JSON.parse(body);
        const { discordId, channelId } = data;
        
        if (discordId && channelId) {
          pendingTickets.set(discordId, channelId);
          console.log(`Ticket enregistre: user ${discordId} -> channel ${channelId}`);
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ success: true }));
        } else {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: 'Missing discordId or channelId' }));
        }
      } catch (error) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Invalid JSON' }));
      }
    });
  } else {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ status: 'F2F RP Ticket Bot running', pendingTickets: pendingTickets.size }));
  }
});

const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`HTTP server ecoute sur le port ${PORT}`);
});

// Login
client.login(config.token);
