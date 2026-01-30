const { S3Client, GetObjectCommand, PutObjectCommand, ListObjectsV2Command } = require("@aws-sdk/client-s3");
const sharp = require("sharp");
const axios = require("axios");

const s3 = new S3Client({ region: process.env.AWS_REGION });

exports.handler = async (event) => {
  try {
    for (const record of event.Records) {
      const bucket = record.s3.bucket.name;
      const key = decodeURIComponent(record.s3.object.key.replace(/\+/g, " "));

      if (!key.startsWith("assets/profile-images/")) continue;
      if (key.includes("/thumbnails/")) continue;

      const fileName = key.split("/").pop();
      const thumbKey = `assets/profile-images/thumbnails/${fileName}`;

      // Check if thumbnail exists via ListObjectsV2
      const listResponse = await s3.send(new ListObjectsV2Command({
        Bucket: bucket,
        Prefix: `assets/profile-images/thumbnails/${fileName}`
      }));

      if (listResponse.Contents && listResponse.Contents.length > 0) {
        console.log(`Thumbnail already exists for ${fileName}, skipping.`);
        continue; // skip if thumbnail exists
      }

      // Get original image
      const image = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: key }));
      const buffer = await streamToBuffer(image.Body);

      // Create thumbnail
      const thumb = await sharp(buffer)
        .resize(120, 120)
        .jpeg({ quality: 60 })
        .toBuffer();

      // Upload thumbnail
      await s3.send(new PutObjectCommand({
        Bucket: bucket,
        Key: thumbKey,
        Body: thumb,
        ContentType: "image/jpeg",
      }));

      // Notify backend
      const imageKey = `assets/profile-images/${fileName}`;
      for (const url of [process.env.BACKEND_LIVE_API_URL,process.env.BACKEND_STAGING_API_URL]) {
        await axios.post(url, {
          profile_image_key: imageKey,
          thumbnail_url: `${process.env.CLOUDFRONT_ASSETS_URL}/${thumbKey}`
        }, {
          headers: { 'X-Lambda-Key': process.env.LAMBDA_API_KEY }
        });
      }

      console.log(`Thumbnail created for ${fileName}`);
    }
  } catch (error) {
    console.error('Error generating thumbnail:', error);
    return { statusCode: 500, body: 'Error' };
  }
};

const streamToBuffer = async (stream) =>
  new Promise((resolve, reject) => {
    const chunks = [];
    stream.on("data", (c) => chunks.push(c));
    stream.on("end", () => resolve(Buffer.concat(chunks)));
    stream.on("error", reject);
  });
